/**
 * `#2104` (`[K9-10]`) Gate 2 Challenger permanent regression tests.
 *
 * Covers boundary, differential, forensic, and tamper-sensitivity invariants for the
 * Nightmare & Hell ruleset parity recordings (`K9-RULES`) and the five 1.13c kernel
 * combat/movement fixes against `D2Game.dll` / `D2Common.dll`:
 *
 * - Fix 1 (`D2Game:0x6FCFB3C0` `SUNITDMG_GetEffectiveResistance113c` + `0x6FC6E230` curse `1/5` break)
 * - Fix 2 (`D2Game:0x6FCFC0B0` / `0x6FCFBD00` / `0x6FCFAD00` differential `dllAbi` vs non-`dllAbi`
 *   for independent multi-channel MDR/PDR negative overflow, Rows 9..11 drain scaling, `dmgPierce`,
 *   `bSkipAbsorb`, and negative-value elemental absorb)
 * - Fix 3 (`D2Game:0x6FCFE1A5..0x6FCFE1F6` `RESULTFLAG_NO_EVENTS (0x20)` guard, melee Frozen Armor
 *   event `1` dispatch, and non-melee missile event `2`/`6` control path)
 * - Fix 4 (`D2Game:0x6FCFD2D2..0x6FCFD343` player block `0x4000` skip, signed `trunc(fbr / 8) + 15`
 *   cooldown across negative FBR, `0x6FC98340` mode table `0..19`, cursor-item rejection, and
 *   unconditional `stat 0x5f` timestamp write)
 * - Fix 5 (`D2Game:0x6FC99BB8..0x6FC99BD5` & `0x6FC9865E` hydrated `stamina == 0` RUN->WALK
 *   downgrade preserving path target and dropping to walk velocity)
 * - Forensic invariants: all 7 `.d2s` saves (checksums, staggered write-back timestamps, 0 red
 *   equipped items via `D2Common:0x6FD76DB0` `ITEMS_CheckRequirements113c`), all 10 deterministic
 *   `.dll-trace.ndjson.gz` headers, exact `D2Common.#10399` + `0x6FC57730` + `0x6FC9941D`
 *   `mulDiv(75, lostExp, 100)` death XP & recovery (`3,007,650`, not naive `3,007,683`),
 *   Hellforge 4-wave drops, Static Field post-floor zero-hit casts, and A5Q5 Ancients level guard
 * - Exact-frame tamper sensitivity across `S2C 0x1C` (XP), `0x1A` (AddExpByte), `0x1E` (stat),
 *   `0xA8` (state), `0x9C` (Hellforge rune wave), `s2cPost`, and unit-state `t0`/`t1`/`st` probes.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { mulDiv113c } from '../../../src/server/common/int-math.ts'
import { ITEMS_CheckRequirements113c } from '../../../src/server/common/items.ts'
import { PATH_GetVelocity113c } from '../../../src/server/common/path.ts'
import {
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
  STATES_CheckState113c,
  STATES_ToggleGfxStateFlag113c,
} from '../../../src/server/common/statlist.ts'
import { registerFrameDmgObserver113c } from '../../../src/server/game/frame-observers-113c.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import {
  CURSES_ScaleImmuneMonsterResistPenalty113c,
  UNITEVENT_RegisterTimerOrItemEventNode113c,
} from '../../../src/server/game/k2-gap-itemdef-113c.ts'
import {
  SUNITDMG_ApplyDamage113c,
  SUNITDMG_ApplyResistancesAndAbsorb113c,
  SUNITDMG_ApplySideEffectsAndKill113c,
  SUNITDMG_GetEffectiveResistance113c,
  getDefaultSUnitDmgHooks113c,
  setDefaultSUnitDmgHooks113c,
  type SUnitDmgHooks113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { PETS_GetFirstPetUnitByType_6FCB6A40_113c } from '../../../src/server/game/k2-w4b5-113c.ts'
import { ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c } from '../../../src/server/game/k2-w9b1-113c.ts'
import {
  D2DynamicPathStrc,
  D2GameStrc,
} from '../../../src/server/mem/layout.generated.ts'
import type { Memory113c, SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { DATATBLS_GetStartExpForLevel113c } from '../../../src/server/tables/datatbls-113c.ts'
import {
  decode0x9C0x9DItemAction,
  getDefault113cItemDataTables,
  hexToBytes,
  readD2sSave113c,
  verifyD2sChecksum,
  type ItemDataTables,
} from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { readActiveUnits } from '../../../tools/oracle/bot/index.ts'
import {
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
} from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const SAVES_K9 = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const BOT_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

const K9_RULES_SAVES = [
  { file: 'k9-rules-nm-combat.d2s', diff: 1 as const },
  { file: 'k9-rules-nm-death-xp.d2s', diff: 1 as const },
  { file: 'k9-rules-nm-ancients-lv35.d2s', diff: 1 as const },
  { file: 'k9-rules-hell-death-xp.d2s', diff: 2 as const },
  { file: 'k9-rules-hell-nec-curses.d2s', diff: 2 as const },
  { file: 'k9-rules-hell-pal-conviction.d2s', diff: 2 as const },
  { file: 'k9-rules-hell-ancients-lv55.d2s', diff: 2 as const },
] as const

const K9_RULES_RECORDINGS = [
  'k9-rules-nm-resists-leech-chill-static',
  'k9-rules-nm-death-xp-corpse',
  'k9-rules-nm-hellforge',
  'k9-rules-nm-ancients-guard',
  'k9-rules-hell-sorc-immunes-chill-static',
  'k9-rules-hell-pal-conviction-leech',
  'k9-rules-hell-nec-curses-break',
  'k9-rules-hell-death-xp-corpse',
  'k9-rules-hell-hellforge',
  'k9-rules-hell-ancients-guard',
] as const

interface TraceRow {
  frame: number
  s2c?: string[]
  s2cPost?: string[]
  t0?: number[][]
  t1?: number[][]
  st?: number[][]
  dmg?: Array<{ att: number[]; def: number[]; hp: number[]; ret: number; raw: number[] }>
}

let tables: ItemDataTables
let resolveAreaBootstrap: ReturnType<typeof createAreaBootstrapResolver>

function loadBundle(name: string): PlayRecordingBundle113c {
  return parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(BOT_DIR, `${name}.d2play.json`), 'utf8')),
  )
}

function loadTraceLines(name: string): string[] {
  const gz = readFileSync(resolve(BOT_DIR, `${name}.dll-trace.ndjson.gz`))
  return gunzipSync(gz)
    .toString('utf8')
    .split('\n')
    .filter((line) => line.length > 0)
}

function truncateBundle(bundle: PlayRecordingBundle113c, maxFrames: number): PlayRecordingBundle113c {
  return {
    ...bundle,
    scenario: {
      ...bundle.scenario,
      frames: maxFrames,
      inputs: bundle.scenario.inputs.filter((x) => x.frame <= maxFrames),
    },
  }
}

function setEffectiveStat(m: Memory113c, pUnit: number, statId: number, target: number): void {
  STATLIST_SetUnitStat113c(m, pUnit, statId, 0, 0)
  const gearDelta = STATLIST_GetUnitStat113c(m, pUnit, statId, 0) | 0
  STATLIST_SetUnitStat113c(m, pUnit, statId, (target - gearDelta) | 0, 0)
}

function flipLastByteHex(hex: string): string {
  const last = (parseInt(hex.slice(-2), 16) ^ 0x01) & 0xff
  return hex.slice(0, -2) + last.toString(16).padStart(2, '0')
}

function makeMovePacket(opcode: 0x01 | 0x03, x: number, y: number): Uint8Array {
  const buf = new Uint8Array(5)
  buf[0] = opcode
  buf[1] = x & 0xff
  buf[2] = (x >> 8) & 0xff
  buf[3] = y & 0xff
  buf[4] = (y >> 8) & 0xff
  return buf
}

beforeAll(async () => {
  tables = getDefault113cItemDataTables()
  const mapService = await loadMapServiceFromDir(TILES_DIR)
  resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
}, 30_000)

describe('[#2104 Challenger] Fix 1 — D2Game:0x6FCFB3C0 effective resistance & 0x6FC6E230 curse 1/5 break', () => {
  it('applies Expansion (0/-40/-100) and Classic (0/-20/-50) penalties incl. resStatId=-1 & 110, exempts 36/37, caps/floors, and gates pierce on monster immunity', () => {
    const d2s = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-rules-nm-combat.d2s')))
    const ad = new LocalKernelD2gsAdapter113c({
      charName: 'ResProbe',
      d2s,
      difficulty: 0,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    const m = ad.bridge.m
    const pGame = ad.bridge.pGame
    const pPlr = ad.handle.getPlayerPtr()

    for (const s of [36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 110]) {
      setEffectiveStat(m, pPlr, s, 0)
    }

    // Expansion (0 / -40 / -100) and Classic (0 / -20 / -50) across resStatId = -1, 39, 110, and exempt 36/37.
    for (const [isExp, expected] of [
      [1, [0, -40, -100]],
      [0, [0, -20, -50]],
    ] as const) {
      m.setU32((pGame + 0x70) >>> 0, isExp)
      for (const diff of [0, 1, 2] as const) {
        m.setU8((pGame + 0x6d) >>> 0, diff)
        expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, -1, 0)).toBe(expected[diff])
        expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 39, 0)).toBe(expected[diff])
        expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 110, 0)).toBe(expected[diff])
        expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 36, 0)).toBe(0)
        expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 37, 0)).toBe(0)
      }
    }

    // Exact player caps & -100 floor in Expansion Hell.
    m.setU32((pGame + 0x70) >>> 0, 1)
    m.setU8((pGame + 0x6d) >>> 0, 2)
    setEffectiveStat(m, pPlr, 36, 80)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 36, 0)).toBe(50) // DR% hard cap 50
    setEffectiveStat(m, pPlr, 37, 99)
    setEffectiveStat(m, pPlr, 38, 0)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 37, 0)).toBe(75)
    setEffectiveStat(m, pPlr, 38, 30)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 37, 0)).toBe(95) // 75 + 30 clamped to 95
    setEffectiveStat(m, pPlr, 43, 185) // 185 - 100 = 85
    setEffectiveStat(m, pPlr, 44, 10)  // cap = 85
    expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 43, 0)).toBe(85)
    setEffectiveStat(m, pPlr, 43, 250) // 250 - 100 = 150 -> capped at 95 when max=+25
    setEffectiveStat(m, pPlr, 44, 25)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 43, 0)).toBe(95)
    setEffectiveStat(m, pPlr, 43, -50) // -50 - 100 = -150 -> floored at -100
    expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 43, 0)).toBe(-100)
    setEffectiveStat(m, pPlr, 110, 200) // 200 - 100 = 100 -> capped at 75 (no maxRes stat)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 110, 0)).toBe(75)

    // Non-hireling monster: no difficulty penalty on res(-1); pierce blocked at >=100, full strength at <100.
    const firstMonId = readActiveUnits(ad).monsters[0]!.unitId
    const pMon = SUNIT_GetServerUnit113c(m, pGame, 1, firstMonId) >>> 0
    m.setU32((pMon + 0x04) >>> 0, 0) // skeleton1 (undead, non-hireling)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, -1, 0)).toBe(0)

    setEffectiveStat(m, pPlr, 335, 135) // Cold Mastery -135%
    setEffectiveStat(m, pPlr, 336, 50)  // Death's Web -50%
    setEffectiveStat(m, pMon, 43, 100)  // unbroken cold immune
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 43, pPlr)).toBe(100)
    setEffectiveStat(m, pMon, 43, 99)   // broken -> full pierce, floored at -100
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 43, pPlr)).toBe(-36)
    setEffectiveStat(m, pMon, 43, 10)   // 10 - 135 = -125 -> -100
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 43, pPlr)).toBe(-100)
    setEffectiveStat(m, pMon, 45, 100)  // unbroken poison immune
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 45, pPlr)).toBe(100)
    setEffectiveStat(m, pMon, 45, 88)   // broken by LR -> 88 - 50 = 38
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 45, pPlr)).toBe(38)
    setEffectiveStat(m, pMon, 110, 0)   // PLR < 100 -> stat 336 pierces to -50
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 110, pPlr)).toBe(-50)

    // Sanctuary (state 0x2f) zeros positive physical resistance on undead monsters.
    setEffectiveStat(m, pMon, 36, 100)
    STATES_ToggleGfxStateFlag113c(m, pPlr, 0x2f, 1)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 36, pPlr)).toBe(0)
    STATES_ToggleGfxStateFlag113c(m, pPlr, 0x2f, 0)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 36, pPlr)).toBe(100)

    // D2Game:0x6FC6E230: negative trunc(/5) rounding on immune (>=100) non-hireling monsters only.
    setEffectiveStat(m, pMon, 41, 100)
    for (const [pen, want] of [
      [-1, 0],
      [-4, 0],
      [-5, -1],
      [-6, -1],
      [-12, -2],
      [-50, -10],
      [-55, -11],
      [-61, -12],
      [-100, -20],
      [-140, -28],
      [-150, -30],
      [50, 50], // positive delta untouched
    ] as const) {
      expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 41, pen, pMon)).toBe(want)
    }
    setEffectiveStat(m, pMon, 41, 99) // non-immune -> full penalty
    expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 41, -140, pMon)).toBe(-140)
    setEffectiveStat(m, pPlr, 41, 150) // player -> never divided by 5
    expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 41, -140, pPlr)).toBe(-140)
  })

  it('applies Normal/NM/Hell penalties (0/-40/-100) to a live prehired hireling and exempts hirelings from 1/5 curse scaling', () => {
    const mercD2s = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-core-merc-a5-prehired.d2s')))
    for (const [diff, expPen] of [
      [0, 0],
      [1, -40],
      [2, -100],
    ] as const) {
      const ad = new LocalKernelD2gsAdapter113c({
        charName: 'MercRes',
        d2s: mercD2s,
        difficulty: diff,
        mapSeed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      ad.bridge.stepFrame()
      const m = ad.bridge.m as SparseMemory113c
      const pGame = ad.bridge.pGame
      const pPlr = ad.handle.getPlayerPtr()
      const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlr, 7, 0, pGame) >>> 0
      expect(pMerc).toBeGreaterThan(0)
      expect(m.u32((pMerc + 0x80) >>> 0) >>> 0).toBe(pGame >>> 0)
      expect(SUNITDMG_GetEffectiveResistance113c(m, pMerc, -1, 0)).toBe(expPen)
      expect(SUNITDMG_GetEffectiveResistance113c(m, pMerc, 36, 0)).toBe(0)
      expect(SUNITDMG_GetEffectiveResistance113c(m, pMerc, 37, 0)).toBe(0)
      if (diff === 2) {
        setEffectiveStat(m, pMerc, 41, 100)
        expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 41, -140, pMerc)).toBe(-140)
      }
    }
  })
})

describe('[#2104 Challenger] Fix 2 — D2Game:0x6FCFC0B0/0x6FCFBD00/0x6FCFAD00 monster-vs-player differential parity', () => {
  it('matches dllAbi byte-for-byte across all 0x70 bytes of D2DamageStrc for independent MDR/PDR negative overflow, drain rows 9..11, pierce, bSkipAbsorb, and negative absorb', () => {
    const d2s = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-rules-nm-combat.d2s')))
    const ad = new LocalKernelD2gsAdapter113c({
      charName: 'MdrDiff',
      d2s,
      difficulty: 2,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    const m = ad.bridge.m
    const pGame = ad.bridge.pGame
    const pPlr = ad.handle.getPlayerPtr()
    const pMon = SUNIT_GetServerUnit113c(m, pGame, 1, readActiveUnits(ad).monsters[0]!.unitId) >>> 0
    m.setU32((pMon + 0x04) >>> 0, 0) // non-hireling hostile monster (mult = 100%)
    m.setU32((pMon + 0xc4) >>> 0, (m.u32((pMon + 0xc4) >>> 0) & 0x7fffffff) >>> 0)

    setEffectiveStat(m, pPlr, 34, 10)  // flat PDR = 10 << 8
    setEffectiveStat(m, pPlr, 35, 20)  // flat MDR = 20 << 8 per elemental channel independently
    setEffectiveStat(m, pPlr, 36, 0)
    setEffectiveStat(m, pPlr, 37, 0)
    for (const s of [39, 41, 43, 45]) setEffectiveStat(m, pPlr, s, 100) // 0 eff res in Hell
    for (const s of [142, 143, 144, 145, 146, 147, 148, 149]) setEffectiveStat(m, pPlr, s, 0)

    const pDmgA = m.alloc(0x70)
    const pDmgB = m.alloc(0x70)

    const cases: ReadonlyArray<readonly [string, Record<number, number>, number]> = [
      // (100-10) + (1-20) + (2-20) + (3-20) + (4-20) = 90 - 70 = 20 << 8 = 5120
      ['multi-channel independent MDR bleed into phys', { 0x08: 100 << 8, 0x10: 1 << 8, 0x1c: 2 << 8, 0x20: 3 << 8, 0x24: 4 << 8 }, 20 << 8],
      // (1-10) + (100-20) = -9 + 80 = 71 << 8
      ['PDR negative bleed into fire', { 0x08: 1 << 8, 0x10: 100 << 8 }, 71 << 8],
      // (1-10) + (1-20) + (1-20) = -47 << 8 = -12032
      ['all-negative channels keep negative dwDmgTotal', { 0x08: 1 << 8, 0x10: 1 << 8, 0x24: 1 << 8 }, -47 << 8],
      // zero channels remain 0 (do not subtract PDR/MDR)
      ['zero channels do not generate negative bleed', { 0x08: 0, 0x10: 0, 0x1c: 50 << 8 }, 30 << 8],
      // negative raw input clamped to 0 without PDR subtraction
      ['negative raw input zeroes channel', { 0x08: (-500) >>> 0, 0x10: 50 << 8 }, 30 << 8],
      // monster drain rows 9..11 scaled 2.0x in Hell; dwLifeLeech (+0x38) summed into dwDmgTotal
      ['monster drain rows 9..11 Hell 2.0x', { 0x08: 20 << 8, 0x38: 1000, 0x3c: 2000, 0x40: 30078 }, (10 << 8) + 2000],
      // dmgPierce +0x54 = 512 halves flat DR/MDR -> (100-5) + (1-10) = 86 << 8
      ['dmgPierce +0x54=512 halves DR/MDR', { 0x08: 100 << 8, 0x10: 1 << 8, 0x54: 512 }, 86 << 8],
      // bSkipAbsorb 0x400 bypasses DR/MDR completely
      ['bSkipAbsorb 0x400 skips DR/MDR', { 0x00: 0x400, 0x08: 100 << 8, 0x10: 10 << 8 }, 110 << 8],
    ]

    for (const [label, fields, expectedTotal] of cases) {
      m.fill(pDmgA, 0x70, 0)
      m.fill(pDmgB, 0x70, 0)
      for (const [offStr, val] of Object.entries(fields)) {
        const off = Number(offStr)
        m.setU32((pDmgA + off) >>> 0, val >>> 0)
        m.setU32((pDmgB + off) >>> 0, val >>> 0)
      }
      const rA = SUNITDMG_ApplyResistancesAndAbsorb113c(m, pGame, pMon, pPlr, pDmgA, true) | 0
      const rB = SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMon, pPlr, pDmgB, pGame, false) | 0
      expect(rA, `${label} dllAbi`).toBe(expectedTotal)
      expect(rB, `${label} non-dllAbi`).toBe(rA)
      for (let off = 0; off < 0x70; off += 4) {
        expect(m.u32((pDmgB + off) >>> 0) | 0, `${label} +0x${off.toString(16)}`).toBe(
          m.u32((pDmgA + off) >>> 0) | 0,
        )
      }
    }

    // Verify NM (1.4x) and Normal (1.0x) monster stamina drain scaling.
    for (const [diff, wantStam] of [
      [0, 30078],
      [1, 42109],
      [2, 60156],
    ] as const) {
      m.setU8((pGame + 0x6d) >>> 0, diff)
      m.fill(pDmgA, 0x70, 0)
      m.fill(pDmgB, 0x70, 0)
      m.setU32((pDmgA + 0x40) >>> 0, 30078)
      m.setU32((pDmgB + 0x40) >>> 0, 30078)
      SUNITDMG_ApplyResistancesAndAbsorb113c(m, pGame, pMon, pPlr, pDmgA, true)
      SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMon, pPlr, pDmgB, pGame, false)
      expect(m.u32((pDmgA + 0x40) >>> 0) | 0, `diff=${diff} dll`).toBe(wantStam)
      expect(m.u32((pDmgB + 0x40) >>> 0) | 0, `diff=${diff} nonDll`).toBe(wantStam)
    }

    // Negative fire (-19<<8 = -4864) into 0x6FCFAD00 with 20% + 5 flat absorb -> fire=0, absLife=-4864, tot=90<<8=23040.
    m.setU8((pGame + 0x6d) >>> 0, 2)
    setEffectiveStat(m, pPlr, 142, 20)
    setEffectiveStat(m, pPlr, 143, 5)
    m.fill(pDmgA, 0x70, 0)
    m.fill(pDmgB, 0x70, 0)
    m.setU32((pDmgA + 0x08) >>> 0, 100 << 8)
    m.setU32((pDmgA + 0x10) >>> 0, 1 << 8)
    m.setU32((pDmgB + 0x08) >>> 0, 100 << 8)
    m.setU32((pDmgB + 0x10) >>> 0, 1 << 8)
    const rAbsA = SUNITDMG_ApplyResistancesAndAbsorb113c(m, pGame, pMon, pPlr, pDmgA, true) | 0
    const rAbsB = SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMon, pPlr, pDmgB, pGame, false) | 0
    expect(rAbsA).toBe(90 << 8)
    expect(rAbsB).toBe(rAbsA)
    expect(m.u32((pDmgB + 0x10) >>> 0) | 0).toBe(0)
    expect(m.u32((pDmgB + 0x48) >>> 0) | 0).toBe(-4864)
  })
})

describe('[#2104 Challenger] Fix 3 & Fix 4 — Frozen Armor melee/NO_EVENTS guard + player block gate (live field)', () => {
  it('enforces RESULTFLAG_NO_EVENTS (0x20), dispatches melee event 1 & missile control event 2, and matches 0x6FCFD2D2/0x6FC98340 across negative FBR, flags, cursor item, and modes 0..19', () => {
    let capturedHooks: SUnitDmgHooks113c | undefined
    registerFrameDmgObserver113c(() => {
      if (capturedHooks === undefined) {
        const h = getDefaultSUnitDmgHooks113c()
        if (h?.onDamagedInMeleeEvents !== undefined) capturedHooks = h
      }
    })
    let ran = false
    try {
      const bundle = loadBundle('k9-rules-hell-sorc-immunes-chill-static')
      replayPlayRecording113c(truncateBundle(bundle, 385), {
        resolveAreaBootstrap,
        tables,
        onFrame: (adapter) => {
          if (ran || adapter.bridge.frame < 380 || capturedHooks === undefined) return
          ran = true
          const m = adapter.bridge.m
          const g = adapter.bridge.pGame
          const pPlr = adapter.handle.getPlayerPtr()
          const pool = readActiveUnits(adapter)
            .monsters.map((u) => ({ ...u, ptr: SUNIT_GetServerUnit113c(m, g, 1, u.unitId) >>> 0 }))
            .filter(
              (u) =>
                u.ptr !== 0 &&
                u.classId < 140 &&
                m.u32((u.ptr + 0x10) >>> 0) !== 0 &&
                m.u32((u.ptr + 0x10) >>> 0) !== 12 &&
                (STATLIST_GetUnitStat113c(m, u.ptr, 43, 0) | 0) < 100 &&
                STATES_CheckState113c(m, u.ptr, 1) === 0,
            )
          expect(pool.length).toBeGreaterThanOrEqual(3)
          const m0 = pool[0]!.ptr
          const m1 = pool[1]!.ptr
          const m2 = pool[2]!.ptr
          const pD = m.alloc(0x70)

          // --- Fix 3: live Frozen Armor (event 1 -> 0x6FC62C70) ---
          STATLIST_SetUnitStat113c(m, pPlr, 7, 5000 << 8, 0)
          STATLIST_SetUnitStat113c(m, pPlr, 6, 5000 << 8, 0)
          const prevHooks = getDefaultSUnitDmgHooks113c()
          setDefaultSUnitDmgHooks113c(capturedHooks)
          const origHead = m.u32((pPlr + 0x90) >>> 0) >>> 0
          try {
            // bApplyResists=0 + RESULTFLAG_NO_EVENTS (0x20) suppresses Frozen Armor.
            m.fill(pD, 0x70, 0)
            m.setU16((pD + 0x04) >>> 0, 0x0021)
            m.setU32((pD + 0x08) >>> 0, 50 << 8)
            SUNITDMG_ApplyDamage113c(m, g, m0, pPlr, pD, 0, undefined, 1)
            expect(STATES_CheckState113c(m, m0, 1)).toBe(0)

            // Normal melee (bApplyResists=0, wResultFlags=0x01) fires Frozen Armor without recursion.
            m.fill(pD, 0x70, 0)
            m.setU16((pD + 0x04) >>> 0, 0x0001)
            m.setU32((pD + 0x08) >>> 0, 50 << 8)
            SUNITDMG_ApplyDamage113c(m, g, m0, pPlr, pD, 0, undefined, 1)
            expect(STATES_CheckState113c(m, m0, 1)).not.toBe(0)

            // Control: bApplyResists=1 missile with hooks lacking onDamagedInMeleeEvents skips event 1 and fires event 2.
            m.fill(pD, 0x70, 0)
            m.setU32(pD, 0x20)
            m.setU16((pD + 0x04) >>> 0, 0x0001)
            m.setU32((pD + 0x08) >>> 0, 50 << 8)
            SUNITDMG_ApplyDamage113c(m, g, m1, pPlr, pD, 1, { suppressDirectS2c: true }, 1)
            expect(STATES_CheckState113c(m, m1, 1)).toBe(0)

            m.setU32((pPlr + 0x90) >>> 0, 0)
            UNITEVENT_RegisterTimerOrItemEventNode113c(m, pPlr, g, 2, 40, 10, 0x6fc62c70, 1, 901)
            SUNITDMG_ApplyDamage113c(m, g, m1, pPlr, pD, 1, { suppressDirectS2c: true }, 1)
            expect(STATES_CheckState113c(m, m1, 1)).not.toBe(0)
          } finally {
            m.setU32((pPlr + 0x90) >>> 0, origHead)
            setDefaultSUnitDmgHooks113c(prevHooks)
          }

          // --- Fix 4: D2Game:0x6FCFD2D2..0x6FCFD343 player block gate ---
          const origMode = m.u32((pPlr + 0x10) >>> 0) >>> 0
          const origFrame = m.get(g, D2GameStrc.dwGameFrame) >>> 0
          try {
            // 0x4000 suppresses block and does NOT overwrite stat 0x5f.
            setEffectiveStat(m, pPlr, 0x66, 0)
            for (const [flags, wantMode, wantLast] of [
              [0x4010, 1, 10],
              [0xc000, 1, 10],
              [0x0010, 9, 500],
              [0x8000, 9, 500],
            ] as const) {
              m.set(g, D2GameStrc.dwGameFrame, 500)
              STATLIST_SetUnitStat113c(m, pPlr, 0x5f, 10, 0)
              m.setU32((pPlr + 0x10) >>> 0, 1)
              m.fill(pD, 0x70, 0)
              m.setU16((pD + 0x04) >>> 0, flags)
              SUNITDMG_ApplySideEffectsAndKill113c(m, g, m2, pPlr, pD)
              expect(m.u32((pPlr + 0x10) >>> 0), `flags=0x${flags.toString(16)} mode`).toBe(wantMode)
              expect(STATLIST_GetUnitStat113c(m, pPlr, 0x5f, 0) | 0, `flags=0x${flags.toString(16)} stat5f`).toBe(wantLast)
            }

            // Signed truncation toward zero: cd = trunc(fbr / 8) + 15, strict `>` (curFrame - last > cd).
            for (const [fbr, lastF, curF, wantBlk] of [
              [-1, 100, 115, false],   // trunc(-1/8)+15 = 15 (NOT floor -1 -> 14!)
              [-1, 100, 116, true],
              [-7, 100, 115, false],
              [-8, 100, 114, false],   // trunc(-8/8)+15 = 14
              [-8, 100, 115, true],
              [-9, 100, 114, false],   // trunc(-9/8)+15 = 14
              [-9, 100, 115, true],
              [-112, 100, 101, false], // cd = 1; 1 > 1 false (avoids fbr=-120 in D2Common 120*x/(x+120))
              [-112, 100, 102, true],
              [-120, 100, 100, false], // cd = 0; 0 > 0 false (does not enter anim speed calc)
              [-128, 100, 100, true],  // cd = -1; 0 > -1 true
              [0, 0, 15, false],       // hydrated lastBlockFrame=0 still enforces cooldown
              [0, 0, 16, true],
              [30, 100, 118, false],   // cd = 18
              [30, 100, 119, true],
            ] as const) {
              setEffectiveStat(m, pPlr, 0x66, fbr)
              expect(STATLIST_GetUnitStat113c(m, pPlr, 0x66, 0) | 0).toBe(fbr)
              m.set(g, D2GameStrc.dwGameFrame, curF)
              STATLIST_SetUnitStat113c(m, pPlr, 0x5f, lastF, 0)
              m.setU32((pPlr + 0x10) >>> 0, 1)
              m.fill(pD, 0x70, 0)
              m.setU16((pD + 0x04) >>> 0, 0x0010)
              SUNITDMG_ApplySideEffectsAndKill113c(m, g, m2, pPlr, pD)
              expect(m.u32((pPlr + 0x10) >>> 0), `fbr=${fbr} dt=${curF - lastF}`).toBe(wantBlk ? 9 : 1)
              expect(STATLIST_GetUnitStat113c(m, pPlr, 0x5f, 0) | 0).toBe(wantBlk ? curF : lastF)
            }

            // 0x6FC98340 mode gate: DEATH(0), GETHIT(4), BLOCK(9), DEAD(17) reject switch; stat 0x5f still written.
            setEffectiveStat(m, pPlr, 0x66, 0)
            for (const [md, allow] of [
              [0, false],
              [1, true],
              [2, true],
              [3, true],
              [4, false],
              [5, true],
              [6, true],
              [7, true],
              [8, true],
              [9, false],
              [10, true],
              [11, true],
              [13, true],
              [14, true],
              [15, true],
              [16, true],
              [17, false],
              [19, true],
            ] as const) {
              const f = 1000 + md * 30
              m.set(g, D2GameStrc.dwGameFrame, f)
              STATLIST_SetUnitStat113c(m, pPlr, 0x5f, 10, 0)
              m.setU32((pPlr + 0x10) >>> 0, md)
              m.fill(pD, 0x70, 0)
              m.setU16((pD + 0x04) >>> 0, 0x0010)
              SUNITDMG_ApplySideEffectsAndKill113c(m, g, m2, pPlr, pD)
              expect(m.u32((pPlr + 0x10) >>> 0), `mode=${md}`).toBe(allow ? 9 : md)
              expect(STATLIST_GetUnitStat113c(m, pPlr, 0x5f, 0) | 0, `mode=${md} stat5f`).toBe(f)
            }

            // Cursor item blocks PLRMODE_BLOCK (0x6FC98340) while still updating stat 0x5f.
            const pInv = m.u32((pPlr + 0x60) >>> 0) >>> 0
            const origCursor = m.u32((pInv + 0x20) >>> 0) >>> 0
            try {
              m.setU32((pInv + 0x20) >>> 0, 0x40001234)
              m.set(g, D2GameStrc.dwGameFrame, 2000)
              STATLIST_SetUnitStat113c(m, pPlr, 0x5f, 10, 0)
              m.setU32((pPlr + 0x10) >>> 0, 1)
              m.fill(pD, 0x70, 0)
              m.setU16((pD + 0x04) >>> 0, 0x0010)
              SUNITDMG_ApplySideEffectsAndKill113c(m, g, m2, pPlr, pD)
              expect(m.u32((pPlr + 0x10) >>> 0)).toBe(1)
              expect(STATLIST_GetUnitStat113c(m, pPlr, 0x5f, 0) | 0).toBe(2000)
            } finally {
              m.setU32((pInv + 0x20) >>> 0, origCursor)
            }
          } finally {
            m.setU32((pPlr + 0x10) >>> 0, origMode)
            m.set(g, D2GameStrc.dwGameFrame, origFrame)
          }
        },
      })
    } finally {
      registerFrameDmgObserver113c(null)
    }
    expect(ran).toBe(true)
  }, 30_000)
})

describe('[#2104 Challenger] Fix 5 — D2Game:0x6FC99BB8 / 0x6FC9865E hydrated stamina==0 RUN->WALK', () => {
  it('downgrades town C2S 0x03 with stamina=0 to TOWN_WALK (6), keeps WALK/NEUTRAL stable, and preserves destination + drops velocity on field stamina=1->0 and hell-nec F707->F708', () => {
    // 1. Hydrated town start-run with stamina=0 -> TOWN_WALK (6) + walk velocity.
    const d2s = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-rules-nm-combat.d2s')))
    const ad = new LocalKernelD2gsAdapter113c({
      charName: 'StamTown',
      d2s,
      difficulty: 1,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    ad.bridge.stepFrame()
    const m = ad.bridge.m
    const p = ad.handle.getPlayerPtr()
    const pPath = m.u32((p + 0x2c) >>> 0) >>> 0
    const sx = m.get(pPath, D2DynamicPathStrc.wPosX)
    const sy = m.get(pPath, D2DynamicPathStrc.wPosY)

    // Already TOWN_NEUTRAL (5) with stam=0 -> stays TOWN_NEUTRAL (5) when idle.
    STATLIST_SetUnitStat113c(m, p, 10, 0, 0)
    ad.bridge.stepFrame()
    expect(m.u32((p + 0x10) >>> 0)).toBe(5)

    // C2S 0x03 (RUN) with stam=0 -> TOWN_WALK (6) at walk velocity with target preserved.
    STATLIST_SetUnitStat113c(m, p, 10, 0, 0)
    ad.bridge.feedC2SPacket(ad.handle.clientId, makeMovePacket(0x03, sx + 4, sy))
    ad.bridge.stepFrame()
    const townRunZeroMode = m.u32((p + 0x10) >>> 0)
    const townRunZeroVel = PATH_GetVelocity113c(m, pPath)
    expect(townRunZeroMode).toBe(6)
    expect(m.get(pPath, D2DynamicPathStrc.wTargetX)).toBe(sx + 4)
    expect(m.get(pPath, D2DynamicPathStrc.wTargetY)).toBe(sy)

    // Already TOWN_WALK (6) with stam=0 -> stays TOWN_WALK (6) at same walk velocity.
    STATLIST_SetUnitStat113c(m, p, 10, 0, 0)
    ad.bridge.feedC2SPacket(ad.handle.clientId, makeMovePacket(0x01, sx + 8, sy))
    ad.bridge.stepFrame()
    expect(m.u32((p + 0x10) >>> 0)).toBe(6)
    expect(PATH_GetVelocity113c(m, pPath)).toBe(townRunZeroVel)

    // 2. Real Swarm-drained field transition in k9-rules-hell-nec-curses-break F707->F708.
    let f707: { mode: number; stam: number; vel: number; tx: number; ty: number } | undefined
    let f708: { mode: number; stam: number; vel: number; tx: number; ty: number } | undefined
    replayPlayRecording113c(truncateBundle(loadBundle('k9-rules-hell-nec-curses-break'), 709), {
      resolveAreaBootstrap,
      tables,
      onFrame: (adapter) => {
        const fr = adapter.bridge.frame
        if (fr !== 707 && fr !== 708) return
        const nm = adapter.bridge.m
        const np = adapter.handle.getPlayerPtr()
        const npath = nm.u32((np + 0x2c) >>> 0) >>> 0
        const snap = {
          mode: nm.u32((np + 0x10) >>> 0),
          stam: STATLIST_GetUnitStat113c(nm, np, 10, 0) | 0,
          vel: PATH_GetVelocity113c(nm, npath),
          tx: nm.get(npath, D2DynamicPathStrc.wTargetX),
          ty: nm.get(npath, D2DynamicPathStrc.wTargetY),
        }
        if (fr === 707) f707 = snap
        else f708 = snap
      },
    })
    expect(f707).toEqual({ mode: 3, stam: 0, vel: 2565, tx: 5770, ty: 4068 })
    expect(f708).toEqual({ mode: 2, stam: 0, vel: 1797, tx: 5770, ty: 4068 })

    // 3. Synthetic field stamina = 1 -> 0 transition mid-RUN preserves destination & drops velocity.
    let pre: { vel: number; tx: number; ty: number } | undefined
    let post: { mode: number; stam: number; vel: number; tx: number; ty: number } | undefined
    let post2: { mode: number; stam: number; vel: number } | undefined
    replayPlayRecording113c(truncateBundle(loadBundle('k9-rules-nm-death-xp-corpse'), 243), {
      resolveAreaBootstrap,
      tables,
      onFrame: (adapter) => {
        const dm = adapter.bridge.m
        const dp = adapter.handle.getPlayerPtr()
        const dpath = dm.u32((dp + 0x2c) >>> 0) >>> 0
        const fr = adapter.bridge.frame
        if (fr === 240) {
          expect(dm.u32((dp + 0x10) >>> 0)).toBe(3)
          pre = {
            vel: PATH_GetVelocity113c(dm, dpath),
            tx: dm.get(dpath, D2DynamicPathStrc.wTargetX),
            ty: dm.get(dpath, D2DynamicPathStrc.wTargetY),
          }
          STATLIST_SetUnitStat113c(dm, dp, 10, 1, 0)
        } else if (fr === 241) {
          post = {
            mode: dm.u32((dp + 0x10) >>> 0),
            stam: STATLIST_GetUnitStat113c(dm, dp, 10, 0) | 0,
            vel: PATH_GetVelocity113c(dm, dpath),
            tx: dm.get(dpath, D2DynamicPathStrc.wTargetX),
            ty: dm.get(dpath, D2DynamicPathStrc.wTargetY),
          }
        } else if (fr === 242) {
          post2 = {
            mode: dm.u32((dp + 0x10) >>> 0),
            stam: STATLIST_GetUnitStat113c(dm, dp, 10, 0) | 0,
            vel: PATH_GetVelocity113c(dm, dpath),
          }
        }
      },
    })
    expect(pre).toBeDefined()
    expect(post).toEqual({ mode: 2, stam: 0, vel: 1536, tx: pre!.tx, ty: pre!.ty })
    expect(post!.vel).toBeLessThan(pre!.vel)
    expect(post2).toEqual({ mode: 2, stam: 0, vel: 1536 })
  }, 30_000)
})

describe('[#2104 Challenger] Forensic invariants — 7 saves, 10 gzip headers, exact XP math, Hellforge, Static Field, A5Q5', () => {
  it('validates all 7 K9-RULES .d2s saves (checksum, staggered timestamps, 0 red/broken equipped items via 0x6FD76DB0) and 10 gzip headers', () => {
    const timestamps = new Set<number>()
    let totalEquipped = 0
    for (const { file, diff } of K9_RULES_SAVES) {
      const raw = new Uint8Array(readFileSync(resolve(SAVES_K9, file)))
      const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
      expect(dv.getUint32(0, true), `${file} magic`).toBe(0xaa55aa55)
      expect(dv.getUint32(4, true), `${file} version`).toBe(96)
      expect(dv.getUint32(8, true), `${file} size`).toBe(raw.byteLength)
      expect(verifyD2sChecksum(raw), `${file} checksum`).toBe(true)
      const ts = dv.getUint32(48, true)
      expect(ts, `${file} non-zero Game.exe timestamp`).toBeGreaterThan(0)
      timestamps.add(ts)

      const parsed = readD2sSave113c(raw, tables)
      const ad = new LocalKernelD2gsAdapter113c({
        charName: 'Check',
        d2s: raw,
        difficulty: diff,
        mapSeed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const m = ad.bridge.m
      const pPlr = ad.handle.getPlayerPtr()
      const pOut = m.alloc(0x10)
      const pInv = m.u32((pPlr + 0x60) >>> 0) >>> 0
      let pIt = pInv !== 0 ? (m.u32((pInv + 0x0c) >>> 0) >>> 0) : 0
      let kernelEq = 0
      while (pIt !== 0) {
        const pData = m.u32((pIt + 0x14) >>> 0) >>> 0
        const mode = m.u32((pIt + 0x10) >>> 0) >>> 0
        if (mode === 1) {
          kernelEq++
          const flags = pData !== 0 ? (m.u32((pData + 0x18) >>> 0) >>> 0) : 0
          const canUse = ITEMS_CheckRequirements113c(m, pIt, pPlr, 1, pOut, (pOut + 4) >>> 0, (pOut + 8) >>> 0)
          expect(canUse, `${file} equipped cid=${m.u32((pIt + 4) >>> 0)} reqs`).not.toBe(0)
          expect(flags & 0x100, `${file} equipped broken flag`).toBe(0)
        }
        pIt = pData !== 0 ? (m.u32((pData + 0x64) >>> 0) >>> 0) : 0
      }
      expect(kernelEq, `${file} equipped count`).toBe(parsed.items.filter((i) => i.location === 1).length)
      totalEquipped += kernelEq
    }
    expect(totalEquipped).toBe(43)
    expect(timestamps.size).toBe(7)

    // Deterministic gzip headers (1f 8b 08, FLG=0, MTIME=0) and s2cOutOfFrame=true on all 10 traces.
    for (const name of K9_RULES_RECORDINGS) {
      const gz = readFileSync(resolve(BOT_DIR, `${name}.dll-trace.ndjson.gz`))
      expect(gz[0], `${name} id1`).toBe(0x1f)
      expect(gz[1], `${name} id2`).toBe(0x8b)
      expect(gz[2], `${name} cm`).toBe(0x08)
      expect(gz[3], `${name} flg`).toBe(0x00)
      expect(gz.readUInt32LE(4), `${name} mtime`).toBe(0)
      const hdr = JSON.parse(gunzipSync(gz).toString('utf8').split('\n', 1)[0]!) as { s2cOutOfFrame?: boolean }
      expect(hdr.s2cOutOfFrame, `${name} oof`).toBe(true)
    }
  }, 30_000)

  it('pins exact D2Common.#10399 + 0x6FC57730 + 0x6FC9941D mulDiv(75, lost, 100) death XP, Hellforge drops, Static Field zero-hit casts, and A5Q5 level guard', () => {
    const rawNm = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-rules-nm-ancients-lv35.d2s')))
    const adNm = new LocalKernelD2gsAdapter113c({
      charName: 'XpNm',
      d2s: rawNm,
      difficulty: 1,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    const m = adNm.bridge.m as SparseMemory113c

    // NM Lv45 Sorc (5% loss, <=0x100000 -> exact mulDiv)
    const nmBase = DATATBLS_GetStartExpForLevel113c(m, 1, 44) >>> 0
    const nmNext = DATATBLS_GetStartExpForLevel113c(m, 1, 45) >>> 0
    expect(nmNext - nmBase).toBe(3_022_566)
    const nmLoss = Math.floor(((nmNext - nmBase) * 5) / 100)
    expect(nmLoss).toBe(151_128)
    expect(mulDiv113c(75, nmLoss, 100)).toBe(113_346)
    expect(30_538_805 - nmLoss).toBe(30_387_677)
    expect(30_387_677 + 113_346).toBe(30_501_023)

    // Hell Lv75 Sorc (10% loss = 4,010,244 > 0x100000 -> trunc(4010244/100)*75 = 3,007,650, NOT 3,007,683!)
    const hBase = DATATBLS_GetStartExpForLevel113c(m, 1, 74) >>> 0
    const hNext = DATATBLS_GetStartExpForLevel113c(m, 1, 75) >>> 0
    expect(hNext - hBase).toBe(40_102_443)
    const hLoss = Math.floor(((hNext - hBase) * 10) / 100)
    expect(hLoss).toBe(4_010_244)
    expect(mulDiv113c(75, hLoss, 100)).toBe(3_007_650)
    expect(Math.trunc((hLoss * 75) / 100)).toBe(3_007_683)
    expect(461_077_369 - hLoss).toBe(457_067_125)
    expect(457_067_125 + 3_007_650).toBe(460_074_775)

    // Hell Lv85 Nec at exact level-base floor -> loss=0, newExp = base + 1 (0x6FC577B2).
    const necBase = DATATBLS_GetStartExpForLevel113c(m, 2, 84) >>> 0
    expect(necBase).toBe(1_050_299_747)

    // Hellforge 4-wave drops verified against real-DLL S2C 0x9C packets.
    for (const [name, expectedRune] of [
      ['k9-rules-nm-hellforge', 'r14'],
      ['k9-rules-hell-hellforge', 'r17'],
    ] as const) {
      const rows = loadTraceLines(name).slice(1).map((l) => JSON.parse(l) as TraceRow)
      const smashF = rows.find((r) => (r.s2c ?? []).includes('890e'))?.frame ?? -1
      expect(smashF).toBeGreaterThan(0)
      const codes: string[] = []
      for (const r of rows) {
        if (r.frame < smashF || r.frame > smashF + 100) continue
        for (const h of r.s2c ?? []) {
          if (h.startsWith('9c00') || h.startsWith('9c02')) {
            const ev = decode0x9C0x9DItemAction(hexToBytes(h), tables)
            if (ev.type === 'ItemEvent') codes.push(ev.item.code.trim())
          }
        }
      }
      expect(codes).toEqual(['gpg', 'skl', 'gly', expectedRune, 'gsb'])
    }

    // Static Field post-floor casts produce 0 dmg events on the floored target (NM 33%, Hell 50%).
    for (const [name, uid, postFloorFrames] of [
      ['k9-rules-nm-resists-leech-chill-static', 86, [1324, 1336]],
      ['k9-rules-hell-sorc-immunes-chill-static', 62, [1423, 1439]],
    ] as const) {
      const rows = loadTraceLines(name).slice(1).map((l) => JSON.parse(l) as TraceRow)
      const byFrame = new Map(rows.map((r) => [r.frame, r]))
      for (const f of postFloorFrames) {
        const hits = (byFrame.get(f)?.dmg ?? []).filter(
          (d) => d.att[0] === 0 && d.def[0] === 1 && d.def[1] === uid && d.ret > 0,
        )
        expect(hits.length, `${name} F${f} post-floor Static hit`).toBe(0)
      }
    }

    // A5Q5 0x6FC7C100 reward level gate rejects NM Lv35/39 (<40) and Hell Lv55/59 (<60);
    // Gate 547 refuses with S2C 0x2C sound 0x13 at F412 while Altar 546 awakens 540..542 at F564.
    const pNmPlr = adNm.handle.getPlayerPtr()
    expect(ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c(m, adNm.bridge.pGame, pNmPlr)).toBe(0)
    STATLIST_SetUnitStat113c(m, pNmPlr, 12, 39, 0)
    expect(ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c(m, adNm.bridge.pGame, pNmPlr)).toBe(0)

    const rawHell = new Uint8Array(readFileSync(resolve(SAVES_K9, 'k9-rules-hell-ancients-lv55.d2s')))
    const adHell = new LocalKernelD2gsAdapter113c({
      charName: 'XpHell',
      d2s: rawHell,
      difficulty: 2,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    const mh = adHell.bridge.m as SparseMemory113c
    const pHellPlr = adHell.handle.getPlayerPtr()
    expect(ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c(mh, adHell.bridge.pGame, pHellPlr)).toBe(0)
    STATLIST_SetUnitStat113c(mh, pHellPlr, 12, 59, 0)
    expect(ACT5Q5_CheckAndGrantAncientsRewardToPlayerAndParty_6FC7C100_113c(mh, adHell.bridge.pGame, pHellPlr)).toBe(0)

    for (const name of ['k9-rules-nm-ancients-guard', 'k9-rules-hell-ancients-guard'] as const) {
      const rows = loadTraceLines(name).slice(1).map((l) => JSON.parse(l) as TraceRow)
      const f412 = rows.find((r) => r.frame === 412)
      expect(f412?.s2c ?? []).toContain('2c00010000001300')
      const f564 = rows.find((r) => r.frame === 564)
      const cids = [...new Set((f564?.t1 ?? []).map((t) => t[1]).filter((c) => c === 540 || c === 541 || c === 542))].sort()
      expect(cids).toEqual([540, 541, 542])
    }
  })
})

describe('[#2104 Challenger] Exact-frame tamper sensitivity across K9-RULES S2C & unit-state probes', () => {
  it('catches single-bit flips in S2C 0x1C (XP), 0x1A (AddExpByte), 0x1E (stat), 0xA8 (state), 0x9C (Hellforge rune), and s2cPost at exact frame', () => {
    const packetCases: ReadonlyArray<{
      name: string
      frame: number
      key: 's2c' | 's2cPost'
      prefix: string
    }> = [
      { name: 'k9-rules-hell-death-xp-corpse', frame: 470, key: 's2cPost', prefix: '1c754a3e1b' }, // post-death XP
      { name: 'k9-rules-hell-death-xp-corpse', frame: 757, key: 's2cPost', prefix: '1c172f6c1b' }, // 75% recovery XP
      { name: 'k9-rules-hell-death-xp-corpse', frame: 487, key: 's2c', prefix: '1e060072' },       // S2C 0x1E stat
      { name: 'k9-rules-hell-nec-curses-break', frame: 1244, key: 's2cPost', prefix: '1a01' },     // Lv85 base+1 XP
      { name: 'k9-rules-hell-nec-curses-break', frame: 196, key: 's2c', prefix: 'a8' },            // curse/state 0xA8
      { name: 'k9-rules-hell-hellforge', frame: 1833, key: 's2c', prefix: '9c00' },                // Lum rune wave 0x9C
      { name: 'k9-rules-nm-resists-leech-chill-static', frame: 11, key: 's2cPost', prefix: '95' }, // out-of-frame s2cPost
    ]

    for (const tc of packetCases) {
      const lines = loadTraceLines(tc.name)
      const rows = lines.slice(1).map((l) => JSON.parse(l) as TraceRow)
      const row = rows.find((r) => r.frame === tc.frame)
      expect(row, `${tc.name} F${tc.frame}`).toBeDefined()
      const arr = row![tc.key]
      expect(arr, `${tc.name} F${tc.frame}.${tc.key}`).toBeDefined()
      const idx = arr!.findIndex((h) => h.startsWith(tc.prefix))
      expect(idx, `${tc.name} F${tc.frame} ${tc.prefix}`).toBeGreaterThanOrEqual(0)
      arr![idx] = flipLastByteHex(arr![idx]!)
      const mutated = [lines[0]!, ...rows.map((r) => JSON.stringify(r))].join('\n') + '\n'
      const bundle = loadBundle(tc.name)
      const cmp = compareOracleWithRecording(mutated, bundle.d2cap, bundle.scenario.frames, {
        expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
      })
      expect(cmp.firstDivergence?.frame, `${tc.name} ${tc.prefix}@F${tc.frame}`).toBe(tc.frame)
    }
  })

  it('catches single-unit tampers in t0 (stat13 XP), t1 (stat6 HP), and st (injected state 28) at exact frame', () => {
    const name = 'k9-rules-nm-death-xp-corpse'
    const lines = loadTraceLines(name)
    const hdr = JSON.parse(lines[0]!) as { statIds: number[] }
    const expCol = 8 + hdr.statIds.indexOf(13)
    const hpCol = 8 + hdr.statIds.indexOf(6)
    const bundle = loadBundle(name)

    const mutations: ReadonlyArray<readonly [string, number, 't0' | 't1' | 'st', (rows: TraceRow[]) => void]> = [
      ['t0 stat13 + 1', 20, 't0', (rows) => { rows.find((r) => r.frame === 20)!.t0![0]![expCol]! += 1 }],
      ['t1 stat6 + 1', 10, 't1', (rows) => { rows.find((r) => r.frame === 10)!.t1![0]![hpCol]! += 1 }],
      ['st inject [0,1,28]', 20, 'st', (rows) => {
        const row = rows.find((r) => r.frame === 20)!
        row.st = [...(row.st ?? []), [0, 1, 28]]
      }],
    ]

    for (const [label, frame, expectedKind, mutate] of mutations) {
      const rows = lines.slice(1).map((l) => JSON.parse(l) as TraceRow)
      mutate(rows)
      const mutated = [lines[0]!, ...rows.map((r) => JSON.stringify(r))].join('\n') + '\n'
      const probe = createUnitStateProbe(mutated)
      replayPlayRecording113c(truncateBundle(bundle, frame + 1), {
        resolveAreaBootstrap,
        tables,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: probe.onFrame,
        onAfterReplay: probe.onAfterReplay,
      })
      const div = probe.finish()
      expect(div?.frame, `${label} frame`).toBe(frame)
      expect(div?.kind, `${label} kind`).toBe(expectedKind)
    }
  }, 30_000)
})
