/**
 * `#2104` (`[K9-10]`) — Nightmare & Hell Ruleset Parity Recordings & Kernel Regression Suite.
 *
 * Verifies all 7 Nightmare (`difficulty=1`) & Hell (`difficulty=2`) 1.13c rulesets against BOTH
 * committed zero-divergence real-DLL OOF recordings (`group: 'K9-RULES'`) and direct live TS
 * kernel invocations, plus permanent regression coverage for all 5 kernel parity bugs discovered
 * against real `samples/d2/D2Game.dll` (`kb/combat/d2game-nm-hell-rulesets-parity-113c.md`):
 *
 * 1. Player resist penalties (`0 / -40 / -100` Exp, cap `75% + max <= 95%`, floor `-100%`,
 *    `STAT_DAMAGERESIST (36)` & `STAT_MAGICRESIST (37)` exempt, plus `resStatId == -1` Rows 9..11
 *    monster drain scaling `1.0x / 1.4x / 2.0x` at `D2Game:0x6FCFB3C0`).
 * 2. Monster immunities (`>= 100%`) & `1/5` breaking (`D2Game:0x6FC6E230`) for Paladin
 *    `123:Conviction`, Necromancer `91:Lower Resist`, `66:Amplify Damage`, and `87:Decrepify`,
 *    plus non-breaking `-enemy resist` (Cold Mastery / Death's Web) blocked while `>= 100%` and
 *    applied at full strength once broken `< 100%`.
 * 3. Random Unique extra UMods (`2` NM, `3` Hell), triple-immunity prevention (`D2Game:0x6FC41BE0`),
 *    and NM/Hell affix behavior (FE `#9`, LE `#17`, CE `#18`, Mana Burn `#25`).
 * 4. Leech (`1/2` NM, `1/3` Hell via `0x6FCFBA40`), Chill (`1/2` NM, `1/4` Hell via `0x6FCFC780`),
 *    and Static Field HP floors (`33%` NM, `50%` Hell via `0x6FC62EC0`).
 * 5. Death XP penalty (`5%` NM, `10%` Hell, level-base clamp) & exact `75%` corpse XP recovery
 *    (`C2S 0x41` respawn + `C2S 0x13` corpse pickup, `D2Game:0x6FC99E40`).
 * 6. Nightmare (`r12..r22`) & Hell (`r15..r25`) Hellforge (`A4Q2`: `S2C 0x89 0x0E`, gems,
 *    difficulty-tiered rune drop, `w27 = 0x2001`).
 * 7. Nightmare (`<40`, Lv35) & Hell (`<60`, Lv55) Ancients (`A5Q5`) level-guard refusals on `L120`.
 * 8. Regression tests for all 5 `#2104` kernel fixes (`0x6FCFB3C0` `resStatId=-1`, `0x6FCFC0B0` /
 *    `0x6FCFBD00` independent MDR negative bleed + `pDmg+0x54` + `bSkipAbsorb` + Rows 9..11,
 *    `0x6FCFE0C0` / `0x6FCFE1B1..0x6FCFE1F2` `bApplyResists` split & Frozen Armor
 *    `UNITEVENT_DAMAGEDINMELEE`, `0x6FCFD2D2..0x6FCFD343` player block `0x6FC98550` mode gate +
 *    signed `trunc(fbr/8)+15` cooldown, `0x6FC9865E` / `0x6FC99BBC..0x6FC99BD5` stamina==0 walk
 *    downgrade & velocity).
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { PATH_GetVelocity113c } from '../../../src/server/common/path.ts'
import {
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
  STATES_CheckState113c,
} from '../../../src/server/common/statlist.ts'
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
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { MONUMOD_ApplyResistanceBonus_6FC41BE0_113c } from '../../../src/server/game/k2-w3b2-113c.ts'
import {
  buildSliceC2SCallees113c,
  type FallenSliceWorld113c,
} from '../../../src/server/game/replay-kernel-113c.ts'
import {
  D2DamageStrc,
  D2DynamicPathStrc,
  D2GameStrc,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import {
  decode0x9C0x9DItemAction,
  decode0xACAssignNpc,
  getDefault113cItemDataTables,
  hexToBytes,
  readD2sSave113c,
  verifyD2sChecksum,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { BotDriver, readActiveUnits } from '../../../tools/oracle/bot/index.ts'
import {
  assertSaveMatchesSpecPostWriteback,
  normalizeQuestWordForLoad113c,
  requireWaypointIndexForAreaId113c,
  validatePrereqSaveSpecFile,
} from '../../../tools/oracle/build-prereq-save.ts'
import {
  compareOracleWithRecording,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from '../../../tools/oracle/import-play-recording.ts'
import { readPlayRecordingManifest } from '../../../tools/oracle/play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const BOT_REC_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const K9_RULES_SPECS_PATH = resolve(K9_SAVES_DIR, 'k9-rules-prereq-specs.json')

const EXPECTED_K9_RULES_SAVES: readonly string[] = [
  'tests/fixtures/oracle/saves/k9/k9-rules-nm-combat.d2s',
  'tests/fixtures/oracle/saves/k9/k9-rules-hell-pal-conviction.d2s',
  'tests/fixtures/oracle/saves/k9/k9-rules-hell-nec-curses.d2s',
  'tests/fixtures/oracle/saves/k9/k9-rules-nm-death-xp.d2s',
  'tests/fixtures/oracle/saves/k9/k9-rules-hell-death-xp.d2s',
  'tests/fixtures/oracle/saves/k9/k9-rules-nm-ancients-lv35.d2s',
  'tests/fixtures/oracle/saves/k9/k9-rules-hell-ancients-lv55.d2s',
]

const EXPECTED_K9_RULES_RECORDINGS: readonly { readonly name: string; readonly difficulty: 1 | 2 }[] = [
  { name: 'k9-rules-nm-resists-leech-chill-static', difficulty: 1 },
  { name: 'k9-rules-hell-sorc-immunes-chill-static', difficulty: 2 },
  { name: 'k9-rules-hell-pal-conviction-leech', difficulty: 2 },
  { name: 'k9-rules-hell-nec-curses-break', difficulty: 2 },
  { name: 'k9-rules-nm-death-xp-corpse', difficulty: 1 },
  { name: 'k9-rules-hell-death-xp-corpse', difficulty: 2 },
  { name: 'k9-rules-nm-hellforge', difficulty: 1 },
  { name: 'k9-rules-hell-hellforge', difficulty: 2 },
  { name: 'k9-rules-nm-ancients-guard', difficulty: 1 },
  { name: 'k9-rules-hell-ancients-guard', difficulty: 2 },
]

interface OracleDmgRow {
  readonly att: readonly [number, number]
  readonly def: readonly [number, number]
  readonly ret: number
  readonly raw: readonly number[]
}

interface OracleTraceRow {
  readonly frame: number
  readonly t0?: readonly (readonly number[])[] | undefined
  readonly t1?: readonly (readonly number[])[] | undefined
  readonly t3?: readonly (readonly number[])[] | undefined
  readonly st?: readonly (readonly number[])[] | undefined
  readonly dmg?: readonly OracleDmgRow[] | undefined
  readonly in?: readonly (readonly [number, string])[] | undefined
  readonly s2c?: readonly string[] | undefined
  readonly s2cPost?: readonly string[] | undefined
}

interface ParsedOracleTrace {
  readonly text: string
  readonly header: { readonly s2cOutOfFrame?: boolean; readonly statIds: readonly number[] }
  readonly rows: readonly OracleTraceRow[]
  readonly col: (statId: number) => number
}

function loadOracleTrace(name: string): ParsedOracleTrace {
  const gz = readFileSync(resolve(BOT_REC_DIR, `${name}.dll-trace.ndjson.gz`))
  const text = gunzipSync(gz).toString('utf8')
  const lines = text.split('\n').filter((l) => l.trim().length > 0)
  const header = JSON.parse(lines[0]!) as { s2cOutOfFrame?: boolean; statIds: number[] }
  const rows = lines.slice(1).map((l) => JSON.parse(l) as OracleTraceRow)
  return {
    text,
    header,
    rows,
    col: (statId: number) => {
      const idx = header.statIds.indexOf(statId)
      if (idx < 0) throw new Error(`statId ${statId} missing in ${name}`)
      return 8 + idx
    },
  }
}

function readQuestWordFromS2c0x28(hex: string, wordIdx: number): number {
  const bytes = hexToBytes(hex)
  const off = 7 + wordIdx * 2
  return (bytes[off]! | (bytes[off + 1]! << 8)) >>> 0
}

describe('[#2104] Nightmare & Hell ruleset parity recordings and kernel regressions', () => {
  const tables = getDefault113cItemDataTables()
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }, 60_000)

  it('commits all 7 K9-RULES prerequisite saves matching k9-rules-prereq-specs.json', () => {
    const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(K9_RULES_SPECS_PATH, 'utf8')))
    expect(specs.map((s) => s.outPath)).toEqual(EXPECTED_K9_RULES_SAVES)
    for (const spec of specs) {
      const fullPath = resolve(REPO_ROOT, spec.outPath)
      expect(existsSync(fullPath), `missing ${spec.outPath}`).toBe(true)
      const raw = new Uint8Array(readFileSync(fullPath))
      expect(verifyD2sChecksum(raw), `bad checksum ${spec.outPath}`).toBe(true)
      const parsed = readD2sSave113c(raw, tables)
      expect(parsed.activeDifficulty).toBe(spec.difficulty)
      expect(parsed.progression).toBe(spec.progression)
      expect(parsed.statusFlags).toBe(spec.statusFlags)
      const expectedWpIndices = Array.from(
        new Set(spec.unlockWaypointAreaIds.map((id) => requireWaypointIndexForAreaId113c(id))),
      ).sort((a, b) => a - b)
      const expectedQuestWordsNormalized: Record<number, number> = {}
      for (let w = 0; w < 48; w++) expectedQuestWordsNormalized[w] = 0
      for (const [k, v] of Object.entries(spec.questWords)) {
        const wIdx = Number(k)
        expectedQuestWordsNormalized[wIdx] = normalizeQuestWordForLoad113c(wIdx, Number(v))
      }
      assertSaveMatchesSpecPostWriteback(parsed, spec, {
        expectedWaypointIndices: expectedWpIndices,
        expectedQuestWordsNormalized,
      })
    }
  })

  it('commits all 10 K9-RULES zero-divergence OOF recordings with deterministic gzip headers', () => {
    const manifest = readPlayRecordingManifest(BOT_REC_DIR)
    const k9RulesEntries = manifest.recordings.filter((r) => r.group === 'K9-RULES')
    expect(k9RulesEntries.map((r) => r.name).sort()).toEqual(
      EXPECTED_K9_RULES_RECORDINGS.map((r) => r.name).sort(),
    )
    for (const spec of EXPECTED_K9_RULES_RECORDINGS) {
      const entry = k9RulesEntries.find((r) => r.name === spec.name)!
      expect(entry.outcome, `${spec.name}: outcome`).toBe('zero-divergence')
      expect(entry.dllFirstDivergence, `${spec.name}: pktDiv`).toBeNull()
      expect(entry.dllFirstStateDivergence, `${spec.name}: stateDiv`).toBeNull()

      const gzBytes = readFileSync(resolve(BOT_REC_DIR, `${spec.name}.dll-trace.ndjson.gz`))
      expect(gzBytes[3], `${spec.name}: gzip FLG must be 0x00`).toBe(0x00)
      expect(gzBytes.readUInt32LE(4), `${spec.name}: gzip MTIME must be 0`).toBe(0)

      const bundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(resolve(BOT_REC_DIR, `${spec.name}.d2play.json`), 'utf8')),
      )
      expect(bundle.scenario.difficulty, `${spec.name}: difficulty`).toBe(spec.difficulty)

      const oracleText = gunzipSync(gzBytes).toString('utf8')
      const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames, {
        expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
      })
      expect(cmp.s2cOutOfFrame, `${spec.name}: s2cOutOfFrame`).toBe(true)
      expect(cmp.droppedInvisibleRecordingPackets, `${spec.name}: 0 dropped F3+`).toBe(0)
      expect(cmp.firstDivergence, `${spec.name}: zero F3+ divergence`).toBeNull()
      expect(cmp.joinSyncMatches, `${spec.name}: F2 join sync matches`).toBe(true)
      expect(strictLockstepViolations(cmp), `${spec.name}: zero strict violations`).toEqual([])
    }
  })

  it('verifies Ruleset 1 + Fixes 1a/1b/4: player resist penalties (0/-40/-100, cap 75..95, floor -100, 36/37 exempt), resStat=-1 drain scaling, MDR negative bleed, and player block mode gate', () => {
    const nmSorcBytes = new Uint8Array(readFileSync(resolve(K9_SAVES_DIR, 'k9-rules-nm-combat.d2s')))
    for (const [diff, expectedPenalty] of [
      [0, 0],
      [1, -40],
      [2, -100],
    ] as const) {
      const adapter = new LocalKernelD2gsAdapter113c({
        charName: 'ResCheck',
        d2s: nmSorcBytes,
        difficulty: diff,
        mapSeed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      const m = adapter.bridge.m
      const pGame = adapter.bridge.pGame
      const pPlr = adapter.handle.getPlayerPtr()

      // Normalize base + total elemental/phys/magic resists cleanly by computing delta from current gear.
      for (const statId of [39, 41, 43, 45] as const) {
        const cur = STATLIST_GetUnitStat113c(m, pPlr, statId, 0) | 0
        const maxBonus = STATLIST_GetUnitStat113c(m, pPlr, statId + 1, 0) | 0
        const expectedCap = Math.min(95, 75 + maxBonus)
        const expectedEff = Math.max(-100, Math.min(expectedCap, cur + expectedPenalty))
        expect(
          SUNITDMG_GetEffectiveResistance113c(m, pPlr, statId, 0),
          `diff=${diff} stat=${statId}`,
        ).toBe(expectedEff)
      }

      // Phys DR% (36, cap 50%) and Magic Resist (37, cap 75%) are strictly exempt from NM/Hell penalty.
      const drCur = STATLIST_GetUnitStat113c(m, pPlr, 36, 0) | 0
      expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 36, 0)).toBe(Math.min(50, drCur))
      const magCur = STATLIST_GetUnitStat113c(m, pPlr, 37, 0) | 0
      expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 37, 0)).toBe(Math.min(75, magCur))

      // Fix 1a (`D2Game:0x6FCFB405..0x6FCFB433`): `resStatId == -1` (Rows 9..11 monster drain)
      // receives exact `0 / -40 / -100` penalty (`1.0x / 1.4x / 2.0x` drain scaling).
      expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, -1, 0)).toBe(expectedPenalty)

      if (diff === 2) {
        // Explicit -100% floor, 75% base cap, +10 maxRes -> 85%, and +40 maxRes -> 95% hard cap checks
        // (account for any pre-existing gear max-resist bonus on Lightning Resist `41 / 42`).
        const gearMaxLtng = STATLIST_GetUnitStat113c(m, pPlr, 42, 0) | 0
        STATLIST_SetUnitStat113c(m, pPlr, 41, -500, 0)
        expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 41, 0)).toBe(-100)
        STATLIST_SetUnitStat113c(m, pPlr, 41, 500, 0)
        STATLIST_SetUnitStat113c(m, pPlr, 42, -gearMaxLtng, 0)
        expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 41, 0)).toBe(75)
        STATLIST_SetUnitStat113c(m, pPlr, 42, 10 - gearMaxLtng, 0)
        expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 41, 0)).toBe(85)
        STATLIST_SetUnitStat113c(m, pPlr, 42, 40 - gearMaxLtng, 0)
        expect(SUNITDMG_GetEffectiveResistance113c(m, pPlr, 41, 0)).toBe(95)

        // Fix 1b (`D2Game:0x6FCFC0B0` + `0x6FCFBD00`): flat MDR (`stat 35 << 8`) subtracts
        // independently from EACH active elemental channel without clamping at 0, so negative
        // overflow bleeds directly into signed `dwDmgTotal`.
        const curDr = STATLIST_GetUnitStat113c(m, pPlr, 34, 0) | 0
        const curMdr = STATLIST_GetUnitStat113c(m, pPlr, 35, 0) | 0
        const pDmg = m.alloc(0x70)
        m.fill(pDmg, 0x70, 0)
        // Set phys = 100<<8 (above curDr), fire = 1<<8 (below curMdr), cold = 1<<8 (below curMdr).
        const physRaw = (curDr + 100) << 8
        const elemRaw = 1 << 8
        expect(curMdr).toBeGreaterThan(1)
        m.set(pDmg, D2DamageStrc.dwPhysDamage, physRaw)
        m.set(pDmg, D2DamageStrc.dwFireDamage, elemRaw)
        m.set(pDmg, D2DamageStrc.dwColdDamage, elemRaw)
        // Zero phys DR% check via exact effective DR%, testing non-dllAbi path (`D2Game:0x6FCFC0B0` / `0x6FCFBD00`).
        const drPct = SUNITDMG_GetEffectiveResistance113c(m, pPlr, 36, 0)
        SUNITDMG_ApplyResistancesAndAbsorb113c(m, 0, pPlr, pDmg, 0, false, false)
        const expectedPhysAfter = Math.trunc(((100 << 8) * (100 - drPct)) / 100)
        const expectedElemNeg = elemRaw - (curMdr << 8) // strictly negative, applied independently twice!
        expect(expectedElemNeg).toBeLessThan(0)
        expect(m.get(pDmg, D2DamageStrc.dwFireDamage) | 0).toBe(expectedElemNeg)
        expect(m.get(pDmg, D2DamageStrc.dwColdDamage) | 0).toBe(expectedElemNeg)
        expect(m.get(pDmg, D2DamageStrc.dwDmgTotal) | 0).toBe(
          expectedPhysAfter + expectedElemNeg + expectedElemNeg,
        )

        // Fix 1b extra checks: `pDmg+0x54` (`0x200 / 0x400` halves flat MDR), `bSkipAbsorb` (`0x400`
        // skips flat MDR & clamps positive resist to 0), and Rows 9..11 (`bAttNonHireMon=1` Hell 2.0x
        // drain + `dwLifeLeech` summed into `dwDmgTotal`).
        m.fill(pDmg, 0x70, 0)
        m.setU32((pDmg + 0x54) >>> 0, 0x200) // half DR/MDR
        m.set(pDmg, D2DamageStrc.dwFireDamage, elemRaw)
        SUNITDMG_ApplyResistancesAndAbsorb113c(m, 0, pPlr, pDmg, pGame, false, false)
        expect(m.get(pDmg, D2DamageStrc.dwFireDamage) | 0).toBe(elemRaw - Math.trunc((0x200 * (curMdr << 8)) / 0x400))

        m.fill(pDmg, 0x70, 0)
        m.setU32(pDmg, 0x400) // bSkipAbsorb=1 for non-demon/non-undead (player)
        m.set(pDmg, D2DamageStrc.dwLtngDamage, 100 << 8) // stat 41 is capped at +95% above -> clamped to 0!
        SUNITDMG_ApplyResistancesAndAbsorb113c(m, 0, pPlr, pDmg, pGame, false, false)
        expect(m.get(pDmg, D2DamageStrc.dwLtngDamage) | 0).toBe(100 << 8)

        const firstMon = readActiveUnits(adapter).monsters[0]!
        const pMonAtt = SUNIT_GetServerUnit113c(m, pGame, 1, firstMon.unitId) >>> 0
        m.fill(pDmg, 0x70, 0)
        m.set(pDmg, D2DamageStrc.dwLifeLeech, 10_000)
        m.set(pDmg, D2DamageStrc.dwManaLeech, 20_000)
        m.set(pDmg, D2DamageStrc.dwStamLeech, 30_078)
        SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMonAtt, pPlr, pDmg, pGame, false, false)
        expect(m.get(pDmg, D2DamageStrc.dwLifeLeech) | 0).toBe(20_000)
        expect(m.get(pDmg, D2DamageStrc.dwManaLeech) | 0).toBe(40_000)
        expect(m.get(pDmg, D2DamageStrc.dwStamLeech) | 0).toBe(60_156)
        expect(m.get(pDmg, D2DamageStrc.dwDmgTotal) | 0).toBe(20_000)

        // Fix 3 (`D2Game:0x6FCFE0C0`, sites `0x6FCFE1A5..0x6FCFE1F7`):
        // Verify on real non-town hostile monsters (L74 in `k9-rules-hell-sorc-immunes-chill-static` F380):
        // - `bApplyResists=0` + `RESULTFLAG_NO_EVENTS (0x20)`: event `1` suppressed.
        // - `bApplyResists=0` without `0x20`: `onDamagedInMeleeEvents` runs; without override event `1` fires.
        // - `bApplyResists=1`: `onDamagedInMeleeEvents` & event `1` do NOT fire; event `2` fires iff `dwHitFlags & 0x20`.
        const sorcBundleRaw = parsePlayRecordingBundle113c(
          JSON.parse(readFileSync(resolve(BOT_REC_DIR, 'k9-rules-hell-sorc-immunes-chill-static.d2play.json'), 'utf8')),
        )
        let fix3Checked = false
        replayPlayRecording113c(
          {
            ...sorcBundleRaw,
            scenario: {
              ...sorcBundleRaw.scenario,
              frames: 381,
              inputs: sorcBundleRaw.scenario.inputs.filter((x) => x.frame <= 381),
            },
          },
          {
            resolveAreaBootstrap,
            tables,
            onFrame: (ad) => {
              if (fix3Checked || ad.bridge.frame !== 380) return
              fix3Checked = true
              const fm = ad.bridge.m
              const fg = ad.bridge.pGame
              const fp = ad.handle.getPlayerPtr()
              const evMon = readActiveUnits(ad)
                .monsters.filter((u) => u.isHostile && !u.isDead && u.classId < 140)
                .map((u) => SUNIT_GetServerUnit113c(fm, fg, 1, u.unitId) >>> 0)
                .filter((ptr) => ptr !== 0 && STATES_CheckState113c(fm, ptr, 1) === 0 && (STATLIST_GetUnitStat113c(fm, ptr, 43, 0) | 0) < 100)
              expect(evMon.length).toBeGreaterThanOrEqual(4)
              const fpDmg = fm.alloc(0x70)
              const savedHead = fm.u32((fp + 0x90) >>> 0) >>> 0
              const hitPhys = ((STATLIST_GetUnitStat113c(fm, fp, 34, 0) | 0) + 100) << 8
              STATLIST_SetUnitStat113c(fm, fp, 7, 5000 << 8, 0)
              STATLIST_SetUnitStat113c(fm, fp, 6, 5000 << 8, 0)
              let meleeHookCalls = 0
              const meleeTestHook = {
                onDamagedInMeleeEvents: () => {
                  meleeHookCalls++
                },
              }
              try {
                fm.setU32((fp + 0x90) >>> 0, 0)
                UNITEVENT_RegisterTimerOrItemEventNode113c(fm, fp, fg, 1, 40, 10, 0x6fc62c70, 1, 801)
                // (i) `bApplyResists=0` + `RESULTFLAG_NO_EVENTS (0x20)` -> event 1 suppressed.
                fm.fill(fpDmg, 0x70, 0)
                fm.setU16((fpDmg + 0x04) >>> 0, 0x21)
                fm.setU32((fpDmg + 0x08) >>> 0, hitPhys)
                SUNITDMG_ApplyDamage113c(fm, fg, evMon[0]!, fp, fpDmg, 0, {}, 1)
                expect(STATES_CheckState113c(fm, evMon[0]!, 1)).toBe(0)
                // (ii) `bApplyResists=0` without `0x20` -> melee hook runs; without override event 1 fires directly.
                fm.fill(fpDmg, 0x70, 0)
                fm.setU16((fpDmg + 0x04) >>> 0, 0x01)
                fm.setU32((fpDmg + 0x08) >>> 0, hitPhys)
                SUNITDMG_ApplyDamage113c(fm, fg, evMon[0]!, fp, fpDmg, 0, meleeTestHook, 1)
                expect(meleeHookCalls).toBe(1)
                SUNITDMG_ApplyDamage113c(fm, fg, evMon[0]!, fp, fpDmg, 0, {}, 1)
                expect(STATES_CheckState113c(fm, evMon[0]!, 1)).not.toBe(0)
                // (iii) `bApplyResists=1` with `onDamagedInMeleeEvents` installed -> melee hook NOT invoked & event 1 NOT fired!
                fm.fill(fpDmg, 0x70, 0)
                fm.setU32(fpDmg, 0x20)
                fm.setU16((fpDmg + 0x04) >>> 0, 0x01)
                fm.setU32((fpDmg + 0x08) >>> 0, hitPhys)
                SUNITDMG_ApplyDamage113c(fm, fg, evMon[1]!, fp, fpDmg, 1, meleeTestHook, 1)
                expect(meleeHookCalls).toBe(1)
                expect(STATES_CheckState113c(fm, evMon[1]!, 1)).toBe(0)
                // (iv) `bApplyResists=1` + event 2 registered: fires on `dwHitFlags=0x20`, NOT on `dwHitFlags=0x00`.
                fm.setU32((fp + 0x90) >>> 0, 0)
                UNITEVENT_RegisterTimerOrItemEventNode113c(fm, fp, fg, 2, 40, 10, 0x6fc62c70, 1, 802)
                fm.fill(fpDmg, 0x70, 0)
                fm.setU16((fpDmg + 0x04) >>> 0, 0x01)
                fm.setU32((fpDmg + 0x08) >>> 0, hitPhys)
                SUNITDMG_ApplyDamage113c(fm, fg, evMon[2]!, fp, fpDmg, 1, meleeTestHook, 1)
                expect(STATES_CheckState113c(fm, evMon[2]!, 1)).toBe(0)
                fm.fill(fpDmg, 0x70, 0)
                fm.setU32(fpDmg, 0x20)
                fm.setU16((fpDmg + 0x04) >>> 0, 0x01)
                fm.setU32((fpDmg + 0x08) >>> 0, hitPhys)
                SUNITDMG_ApplyDamage113c(fm, fg, evMon[3]!, fp, fpDmg, 1, meleeTestHook, 1)
                expect(STATES_CheckState113c(fm, evMon[3]!, 1)).not.toBe(0)
              } finally {
                fm.setU32((fp + 0x90) >>> 0, savedHead)
              }
            },
          },
        )
        expect(fix3Checked).toBe(true)

        // Fix 4 (`D2Game:0x6FCFD2D2..0x6FCFD343`): player block (`0x8010`) routes through
        // `0x6FC98340`/`0x6FC97FA0` — never interrupts `GETHIT (4)`, `BLOCK (9)`, `DEATH (0)`, or
        // `DEAD (17)` (while still writing `stat 0x5f`), skips on `0x4000`, checks strict `>` on
        // `Math.trunc(fbr / 8) + 15` (including negative `fbr`!), and triggers on `NEUTRAL (1)`.
        m.set(pGame, D2GameStrc.dwGameFrame, 500)
        STATLIST_SetUnitStat113c(m, pPlr, 0x5f, 100, 0)
        const gearFbr = STATLIST_GetUnitStat113c(m, pPlr, 0x66, 0) | 0
        STATLIST_SetUnitStat113c(m, pPlr, 0x66, -gearFbr, 0) // effective fbr = 0 -> cooldown = 15
        m.fill(pDmg, 0x70, 0)
        m.set(pDmg, D2DamageStrc.wResultFlags, 0x10)
        let blockTriggered = 0
        const hooks = {
          suppressDirectS2c: true,
          onPlayerBlock: () => {
            blockTriggered++
          },
        }
        // In town check: use room=0 (pPath=0) so non-town block branch runs directly.
        const savedPath = m.get(pPlr, D2UnitStrc.pPath)
        m.set(pPlr, D2UnitStrc.pPath, 0)
        try {
          for (const lockedMode of [0, 4, 9, 17] as const) {
            m.set(pPlr, D2UnitStrc.dwAnimMode, lockedMode)
            STATLIST_SetUnitStat113c(m, pPlr, 0x5f, 100, 0)
            SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, 0, pPlr, pDmg, hooks)
            expect(blockTriggered, `mode ${lockedMode} must not transition to block`).toBe(0)
            expect(STATLIST_GetUnitStat113c(m, pPlr, 0x5f, 0) | 0).toBe(500)
          }
          // `0x4000` skips block AND does not touch stat 0x5f (`0x6FCFD2D9: test ah, 0x40; jne ret`).
          m.set(pPlr, D2UnitStrc.dwAnimMode, 1)
          STATLIST_SetUnitStat113c(m, pPlr, 0x5f, 100, 0)
          m.set(pDmg, D2DamageStrc.wResultFlags, 0x4010)
          SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, 0, pPlr, pDmg, hooks)
          expect(blockTriggered).toBe(0)
          expect(STATLIST_GetUnitStat113c(m, pPlr, 0x5f, 0) | 0).toBe(100)
          // Exact boundary `curFrame - lastBlockFrame === cooldown (15)` must NOT block (`jle`).
          m.set(pDmg, D2DamageStrc.wResultFlags, 0x10)
          STATLIST_SetUnitStat113c(m, pPlr, 0x5f, 485, 0) // 500 - 485 = 15 <= 15
          SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, 0, pPlr, pDmg, hooks)
          expect(blockTriggered).toBe(0)
          // Negative `fbr = -9`: `Math.trunc(-9/8) + 15 = 14` (NOT `(-9>>3) + 15 = 13`!).
          // At delta = 14 (500 - 486 = 14 <= 14) -> skipped; at delta = 15 (500 - 485 = 15 > 14) -> triggers!
          STATLIST_SetUnitStat113c(m, pPlr, 0x66, -9 - gearFbr, 0)
          STATLIST_SetUnitStat113c(m, pPlr, 0x5f, 486, 0)
          SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, 0, pPlr, pDmg, hooks)
          expect(blockTriggered, 'neg fbr=-9 cooldown=14 rejects delta=14').toBe(0)
          STATLIST_SetUnitStat113c(m, pPlr, 0x5f, 485, 0)
          SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, 0, pPlr, pDmg, hooks)
          expect(blockTriggered, 'neg fbr=-9 cooldown=14 allows delta=15').toBe(1)
          expect(STATLIST_GetUnitStat113c(m, pPlr, 0x5f, 0) | 0).toBe(500)
        } finally {
          m.set(pPlr, D2UnitStrc.pPath, savedPath)
          STATLIST_SetUnitStat113c(m, pPlr, 0x66, 0, 0)
        }

        // Fix 5 (`D2Game:0x6FC9865E` non-hydrated `stamina == 0` RUN->WALK downgrade + WALK velocity).
        const pPath = m.get(pPlr, D2UnitStrc.pPath) >>> 0
        const px = m.get(pPath, D2DynamicPathStrc.wPosX)
        const py = m.get(pPath, D2DynamicPathStrc.wPosY)
        const sliceWorld = (adapter.bridge as unknown as { sliceWorld: FallenSliceWorld113c }).sliceWorld
        const onStartWalkOrRun = buildSliceC2SCallees113c(sliceWorld).onStartWalkOrRun!
        const savedAnim = m.u32(0x6fdf0b4c) >>> 0
        try {
          m.setU32(0x6fdf0b4c, 0)
          STATLIST_SetUnitStat113c(m, pPlr, 10, 0, 0)
          onStartWalkOrRun(m, pGame, pPlr, 2, px + 3, py, 0)
          const walkVel = PATH_GetVelocity113c(m, pPath)
          onStartWalkOrRun(m, pGame, pPlr, 3, px + 3, py, 0)
          expect(m.get(pPlr, D2UnitStrc.dwAnimMode)).toBe(6) // town walk (not PLRMODE_RUN=3)
          expect(PATH_GetVelocity113c(m, pPath)).toBe(walkVel)
        } finally {
          m.setU32(0x6fdf0b4c, savedAnim)
        }
      }
    }

    // Real-DLL proof of Fix 1a (2.0x Hell Swarm stamina drain) & Fix 5 (stamina==0 walk downgrade)!
    const necTrace = loadOracleTrace('k9-rules-hell-nec-curses-break')
    const stamCol = necTrace.col(10)
    const highStamDrains = necTrace.rows.flatMap((r) =>
      (r.dmg ?? []).filter((d) => d.def[0] === 0 && (d.raw[16] ?? 0) >= 40_000),
    )
    expect(highStamDrains.length).toBeGreaterThanOrEqual(10)
    // F707: mode=3 (RUN) with stamina drained to 0 -> F708: mode=2 (WALK) per D2Game:0x6FC99BC4..0x6FC99BD5!
    const f707Plr = necTrace.rows.find((r) => r.frame === 707)?.t0?.find((u) => u[0] === 1)
    const f708Plr = necTrace.rows.find((r) => r.frame === 708)?.t0?.find((u) => u[0] === 1)
    expect(f707Plr?.[2]).toBe(3)
    expect(f707Plr?.[stamCol]).toBe(0)
    expect(f708Plr?.[2]).toBe(2)
    expect(f708Plr?.[stamCol]).toBe(0)
  }, 60_000)

  it('verifies Ruleset 2: monster immunities (>=100%), exact 1/5 breaking (Conviction/LR/Amp/Decrep), and post-break full -enemy resist (Cold Mastery / Death Web)', () => {
    // 1. Direct live-kernel proof of `D2Game:0x6FC6E230` & `0x6FCFB3C0` pierce gating.
    const hellSorcBytes = new Uint8Array(readFileSync(resolve(K9_SAVES_DIR, 'k9-hell-sorc-a1-a5.d2s')))
    const driver = BotDriver.create({
      d2s: hellSorcBytes,
      mapSeed: 12345,
      difficulty: 2,
      resolveAreaBootstrap,
      maxFrames: 60,
    })
    driver.stepFrames(3)
    const m = driver.adapter.bridge.m
    const pGame = driver.adapter.bridge.pGame
    const pPlr = driver.adapter.handle.getPlayerPtr()
    // Reuse a live non-hireling monster (town NPC unit type 1 is non-hireling monster for stat math).
    const firstMon = readActiveUnits(driver.adapter).monsters[0]!
    const pMon = SUNIT_GetServerUnit113c(m, pGame, 1, firstMon.unitId) >>> 0
    expect(pMon).not.toBe(0)

    // Immune monster (100%): all 4 breaking skills scale by exact `trunc(val / 5)`!
    STATLIST_SetUnitStat113c(m, pMon, 41, 100, 0) // Ltng Immune
    STATLIST_SetUnitStat113c(m, pMon, 45, 100, 0) // Pois Immune
    STATLIST_SetUnitStat113c(m, pMon, 36, 100, 0) // Phys Immune
    STATLIST_SetUnitStat113c(m, pMon, 43, 110, 0) // Cold Immune (110%)
    expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 41, -140, pMon)).toBe(-28) // Conviction -140 -> -28 (100->72)
    expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 41, -150, pMon)).toBe(-30) // Conviction cap -150 -> -30
    expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 45, -60, pMon)).toBe(-12)  // Lower Resist -60 -> -12 (100->88)
    expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 45, -62, pMon)).toBe(-12)  // trunc(-62/5) = -12
    expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 36, -100, pMon)).toBe(-20) // Amplify Damage -100 -> -20 (100->80)
    expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 36, -50, pMon)).toBe(-10)  // Decrepify -50 -> -10 (100->90)
    // Non-immune monster (<100%) receives full unscaled reduction!
    STATLIST_SetUnitStat113c(m, pMon, 39, 99, 0)
    expect(CURSES_ScaleImmuneMonsterResistPenalty113c(m, 39, -140, pMon)).toBe(-140)

    // Non-breaking `-enemy resist` (Cold Mastery `stat 335` already active as passive on `k9-hell-sorc-a1-a5.d2s`,
    // plus Death's Web `stat 336`): blocked on unbroken `>= 100%`, applied at FULL strength once broken `< 100%`!
    const cmPierce = STATLIST_GetUnitStat113c(m, pPlr, 335, 0) | 0
    expect(cmPierce).toBe(85)
    const basePoisPierce = STATLIST_GetUnitStat113c(m, pPlr, 336, 0) | 0
    STATLIST_SetUnitStat113c(m, pPlr, 336, 50 - basePoisPierce, 0)
    expect(STATLIST_GetUnitStat113c(m, pPlr, 336, 0) | 0).toBe(50)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 43, pPlr)).toBe(110) // unbroken: CM ignored
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 45, pPlr)).toBe(100) // unbroken: DWeb ignored
    // Broken by Conviction (-28 -> 82) & Lower Resist (-12 -> 88): full pierce applies!
    STATLIST_SetUnitStat113c(m, pMon, 43, 82, 0)
    STATLIST_SetUnitStat113c(m, pMon, 45, 88, 0)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 43, pPlr)).toBe(-3) // 82 - 85 = -3
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMon, 45, pPlr)).toBe(38) // 88 - 50 = 38

    // 2. Real-DLL trace proof across all 3 Hell immunity recordings:
    // (a) Hell Sorc: genuine NON-Frozen-Armor (`(raw[1] & 0x20) === 0`) Cold & Fire spell collisions
    //     on unbroken Cold Immune (`c43:corruptrogue1`, `ResCo(H)=100`, despite active Cold Mastery
    //     `stat 335 = 85`!) and Fire Immune (`c19:fallen1` / `c58:fallenshaman1`, `ResFi(H)=100`)!
    const sorcTrace = loadOracleTrace('k9-rules-hell-sorc-immunes-chill-static')
    const sorcHpCol = sorcTrace.col(6)
    const sorcMaxHpCol = sorcTrace.col(7)
    const sorcUidClass = new Map<number, number>()
    for (const r of sorcTrace.rows) {
      for (const u of r.t1 ?? []) sorcUidClass.set(u[0]!, u[1]!)
    }
    // Verify authentic missiles spawned in L3: `59:icebolt`, `261:frozenorbbolt`, and `62:fireball`.
    expect(sorcTrace.rows.some((r) => (r.t3 ?? []).some((m) => m[1] === 59))).toBe(true)
    expect(sorcTrace.rows.some((r) => (r.t3 ?? []).some((m) => m[1] === 261))).toBe(true)
    expect(sorcTrace.rows.some((r) => (r.t3 ?? []).some((m) => m[1] === 62))).toBe(true)
    // Cold Immune `c43` (uid=64 Ice Bolt at F860 + uid=64/65 Frozen Orb shards F870..F906):
    // all non-Frozen-Armor collisions deal 0 damage, 0 cold length, and NEVER apply STATE_COLD (11)!
    const coldImmHits = sorcTrace.rows.flatMap((r) =>
      (r.dmg ?? [])
        .filter((d) => d.att[0] === 0 && d.def[0] === 1 && ((d.raw[1] ?? 0) & 0x20) === 0 && sorcUidClass.get(d.def[1]) === 43)
        .map((d) => ({ frame: r.frame, d })),
    )
    expect(coldImmHits.some((h) => h.frame === 860 && h.d.def[1] === 64)).toBe(true) // Ice Bolt collision
    expect(coldImmHits.length).toBeGreaterThanOrEqual(12) // 1 Ice Bolt + 11 Frozen Orb bolts
    for (const { frame, d } of coldImmHits) {
      expect(d.ret, `ColdImm F${frame} uid=${d.def[1]} ret`).toBe(0)
      expect(d.raw[9] ?? 0, `ColdImm F${frame} cold`).toBe(0)
      expect(d.raw[12] ?? 0, `ColdImm F${frame} clen`).toBe(0)
    }
    for (const ciUid of [64, 65] as const) {
      expect(sorcTrace.rows.some((r) => (r.st ?? []).some((s) => s[0] === 1 && s[1] === ciUid && s.includes(11)))).toBe(false)
      const f910 = sorcTrace.rows.find((r) => r.frame === 910)!.t1!.find((u) => u[0] === ciUid)!
      expect(f910[sorcHpCol]).toBe(f910[sorcMaxHpCol]) // 100% untouched HP after Cold Mastery -85% hits
    }
    // Fire Immune `c19`/`c58` (uid=62, 61, 59 at F957 right after `t3:62 fireball` F954..F956):
    // 3 non-Frozen-Armor direct+splash hits with `ret === 0, fire === 0` and 100% untouched HP!
    const f957Row = sorcTrace.rows.find((r) => r.frame === 957)!
    const fireImmHits = (f957Row.dmg ?? []).filter(
      (d) =>
        d.att[0] === 0 &&
        d.def[0] === 1 &&
        ((d.raw[1] ?? 0) & 0x20) === 0 &&
        (sorcUidClass.get(d.def[1]) === 19 || sorcUidClass.get(d.def[1]) === 58),
    )
    expect(fireImmHits.length).toBe(3)
    for (const d of fireImmHits) {
      expect(d.ret).toBe(0)
      expect(d.raw[4] ?? 0).toBe(0)
      const u = f957Row.t1!.find((t) => t[0] === d.def[1])!
      expect(u[sorcHpCol]).toBe(u[sorcMaxHpCol])
    }

    // (b) Hell Paladin: unbroken `F222` FoH (`ret===0`, no state 28) -> `123:Conviction` (`STATE_CONVICTION=28`)
    //     breaks Lightning Immune uid=10 -> `F285` FoH deals exact `68,003` ltng dmg!
    const palTrace = loadOracleTrace('k9-rules-hell-pal-conviction-leech')
    const palF222 = palTrace.rows.find((r) => r.frame === 222)!
    expect((palF222.st ?? []).some((s) => s[0] === 1 && s[1] === 10 && s.includes(28))).toBe(false)
    expect((palF222.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 10 && d.ret === 0)).toBe(true)
    const palF285 = palTrace.rows.find((r) => r.frame === 285)!
    expect((palF285.st ?? []).some((s) => s[0] === 1 && s[1] === 10 && s.includes(28))).toBe(true)
    expect((palF285.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 10 && d.raw[7] === 68_003)).toBe(true)

    // (c) Hell Necro: `91:Lower Resist (61)` + Death's Web (`stat 336=50`) breaks Poison Immune uid=24
    //     (`F171 ret=0` -> `F214 raw[10]=2794` [62% effective vs ~12% w/o DWeb] + `STATE_POISON=2`),
    //     and `66:Amplify Damage (9)` & `87:Decrepify (60)` break Physical Immune uid=65 (`c87`):
    //     unbroken `F382 raw[2]=0` (only fire `ret=1028`) -> Amp `F501 raw[2]=2073` -> Decrep `F653 raw[2]=1075`!
    const necTrace = loadOracleTrace('k9-rules-hell-nec-curses-break')
    const necByF = new Map(necTrace.rows.map((r) => [r.frame, r]))
    expect((necByF.get(171)!.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 24 && d.ret === 0 && d.raw[10] === 0)).toBe(true)
    const necF214St = (necByF.get(214)!.st ?? []).find((s) => s[0] === 1 && s[1] === 24)!
    expect(necF214St).toContain(61)
    expect(necF214St).toContain(2)
    expect((necByF.get(214)!.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 24 && d.raw[10] === 2_794)).toBe(true)
    // Physical channel (`raw[2] = dwPhysDamage`) on Physical Immune Swarm uid=65:
    expect((necByF.get(382)!.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 65 && d.raw[2] === 0)).toBe(true)
    expect((necByF.get(501)!.st ?? []).find((s) => s[0] === 1 && s[1] === 65)).toContain(9)
    expect((necByF.get(501)!.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 65 && d.raw[2] === 2_073)).toBe(true)
    expect((necByF.get(653)!.st ?? []).find((s) => s[0] === 1 && s[1] === 65)).toContain(60)
    expect((necByF.get(653)!.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 65 && d.raw[2] === 1_075)).toBe(true)
  })

  it('verifies Ruleset 3 + Fix 2: triple-immunity cap (0x6FC41BE0), NM/Hell Unique boss fights, and Frozen Armor reactive UNITEVENT_DAMAGEDINMELEE', () => {
    const nmSorcBytes = new Uint8Array(readFileSync(resolve(K9_SAVES_DIR, 'k9-rules-nm-combat.d2s')))
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'UModCheck',
      d2s: nmSorcBytes,
      difficulty: 2,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const mon = readActiveUnits(adapter).monsters[0]!
    const pMon = SUNIT_GetServerUnit113c(m, pGame, 1, mon.unitId) >>> 0

    // Already 2 immunities (Fire=100, Cold=100): `0x6FC41BE0` must NOT grant a 3rd immunity,
    // while Stone Skin (`0x1C`) still doubles defense (`stat 0x1F`).
    STATLIST_SetUnitStat113c(m, pMon, 39, 100, 0) // Fire immune #1
    STATLIST_SetUnitStat113c(m, pMon, 43, 100, 0) // Cold immune #2
    STATLIST_SetUnitStat113c(m, pMon, 41, 50, 0)  // Ltng non-immune
    STATLIST_SetUnitStat113c(m, pMon, 36, 50, 0)  // Phys non-immune
    STATLIST_SetUnitStat113c(m, pMon, 0x1f, 200, 0)
    MONUMOD_ApplyResistanceBonus_6FC41BE0_113c(m, pMon, 0x11, 1) // LE (+75 ltng) blocked
    MONUMOD_ApplyResistanceBonus_6FC41BE0_113c(m, pMon, 0x08, 1) // Spectral Hit (+40) blocked
    MONUMOD_ApplyResistanceBonus_6FC41BE0_113c(m, pMon, 0x1c, 1) // Stone Skin (+50 phys blocked, def doubled!)
    expect(STATLIST_GetUnitStat113c(m, pMon, 41, 0) | 0).toBe(50)
    expect(STATLIST_GetUnitStat113c(m, pMon, 36, 0) | 0).toBe(50)
    expect(STATLIST_GetUnitStat113c(m, pMon, 0x1f, 0) | 0).toBe(400)

    // With only 1 immunity (Fire=100), CE (`0x12`, +75 cold) IS permitted to grant immunity #2.
    STATLIST_SetUnitStat113c(m, pMon, 43, 40, 0)
    MONUMOD_ApplyResistanceBonus_6FC41BE0_113c(m, pMon, 0x12, 1)
    expect(STATLIST_GetUnitStat113c(m, pMon, 43, 0) | 0).toBe(115)

    // Real-DLL trace proof from decoded `S2C 0xAC` AssignNPC packets:
    // Nightmare random Uniques roll exactly 2 UMods (including CE `#18` on uid=21 & LE `#17` on uid=32),
    // and Hell random Uniques roll exactly 3 UMods (including Mana Burn `#25` on `hell-sorc`)!
    const collectRandomUniqueMods = (tr: ParsedOracleTrace): Map<number, number[]> => {
      const out = new Map<number, number[]>()
      for (const r of tr.rows) {
        for (const h of r.s2c ?? []) {
          if (!h.startsWith('ac')) continue
          const ev = decode0xACAssignNpc(hexToBytes(h), tables)
          if (
            ev.type === 'UnitAssign' &&
            ev.unit.isUnique === true &&
            ev.unit.isChampion !== true &&
            ev.unit.isSuperUnique !== true
          ) {
            const mods = (ev.unit.bossMods ?? []).filter((u) => u > 4)
            if (mods.length > 0 && !out.has(ev.unit.id)) {
              out.set(ev.unit.id, mods)
            }
          }
        }
      }
      return out
    }
    const nmTrace = loadOracleTrace('k9-rules-nm-resists-leech-chill-static')
    const nmUniqueMods = collectRandomUniqueMods(nmTrace)
    expect(nmUniqueMods.size).toBe(6)
    for (const [uid, mods] of nmUniqueMods) {
      expect(mods.length, `NM random unique uid=${uid} mods=${mods.join(',')}`).toBe(2)
    }
    expect(nmUniqueMods.get(21)).toContain(18) // Cold Enchanted (#18)
    expect(nmUniqueMods.get(32)).toContain(17) // Lightning Enchanted (#17)
    const nmDead = new Set(nmTrace.rows.flatMap((r) => (r.t1 ?? []).filter((u) => u[2] === 12).map((u) => u[0]!)))
    expect(nmDead.has(21)).toBe(true)
    expect(nmDead.has(32)).toBe(true)
    // Verify real CE death Frost Nova (`194:coldunique`) & LE charged bolt (`195:lightunique`) missiles in NM!
    expect(nmTrace.rows.reduce((acc, r) => acc + (r.t3 ?? []).filter((m) => m[1] === 194).length, 0)).toBeGreaterThanOrEqual(100)
    expect(nmTrace.rows.reduce((acc, r) => acc + (r.t3 ?? []).filter((m) => m[1] === 195).length, 0)).toBeGreaterThanOrEqual(100)

    let totalHellRandomUniques = 0
    const allHellMods = new Set<number>()
    for (const hellName of [
      'k9-rules-hell-sorc-immunes-chill-static',
      'k9-rules-hell-pal-conviction-leech',
      'k9-rules-hell-nec-curses-break',
      'k9-rules-hell-hellforge',
    ] as const) {
      const hMods = collectRandomUniqueMods(loadOracleTrace(hellName))
      expect(hMods.size, `${hellName}: random uniques`).toBeGreaterThanOrEqual(2)
      for (const [uid, mods] of hMods) {
        expect(mods.length, `${hellName} random unique uid=${uid} mods=${mods.join(',')}`).toBe(3)
        for (const u of mods) allHellMods.add(u)
        totalHellRandomUniques++
      }
    }
    expect(totalHellRandomUniques).toBe(13)
    expect(allHellMods.has(25)).toBe(true) // Mana Burn (#25)
    expect(allHellMods.has(9)).toBe(true)  // Fire Enchanted (#9)
    expect(allHellMods.has(17)).toBe(true) // Lightning Enchanted (#17)
    expect(allHellMods.has(18)).toBe(true) // Cold Enchanted (#18)

    // Real Hell Fire Enchanted (`#9`) SuperUnique kill: Hephasto (`SU#30`, `c409`, `mods=[27,30,26,9,22]`)
    // in `k9-rules-hell-hellforge` dies and emits 13 frames of `t3:117` (`monstercorpseexplode`)!
    const hellHfTrace = loadOracleTrace('k9-rules-hell-hellforge')
    let hephMods: number[] = []
    for (const r of hellHfTrace.rows) {
      for (const h of r.s2c ?? []) {
        if (!h.startsWith('ac')) continue
        const ev = decode0xACAssignNpc(hexToBytes(h), tables)
        if (ev.type === 'UnitAssign' && ev.unit.isSuperUnique && ev.unit.id === 30 && ev.unit.classId === 409) {
          hephMods = (ev.unit.bossMods ?? []).filter((u) => u > 4)
        }
      }
    }
    expect(hephMods).toContain(9) // Fire Enchanted (#9)
    expect(hellHfTrace.rows.some((r) => (r.t1 ?? []).some((u) => u[0] === 30 && u[2] === 12))).toBe(true)
    expect(hellHfTrace.rows.filter((r) => (r.t3 ?? []).some((m) => m[1] === 117)).length).toBe(13)

    // Real Hell Mana Burn (`#25`) hit: `k9-rules-hell-nec-curses-break` F1073 (`uid=93 -> plr`,
    // `raw[15] dwManaLeech = 5,142,800`, player mana drained `114,052 -> 0`!).
    const necMbTrace = loadOracleTrace('k9-rules-hell-nec-curses-break')
    const necMpCol = necMbTrace.col(8)
    const necF1072 = necMbTrace.rows.find((r) => r.frame === 1072)!
    const necF1073 = necMbTrace.rows.find((r) => r.frame === 1073)!
    expect(necF1072.t0!.find((u) => u[0] === 1)![necMpCol]).toBe(114_052)
    expect((necF1073.dmg ?? []).some((d) => d.att[1] === 93 && d.def[0] === 0 && d.raw[15] === 5_142_800)).toBe(true)
    expect(necF1073.t0!.find((u) => u[0] === 1)![necMpCol]).toBe(0)

    // Fix 3 (`D2Game:0x6FCFE0C0` site `0x6FCFE1F2` -> `0x6FC62C70`): Frozen Armor reactive
    // `UNITEVENT_DAMAGEDINMELEE (1)` emits `S2C 0x11` overlay `0x2A (42)` + `STATE_FREEZE (1)` across all 4 Sorc traces!
    for (const sorcName of [
      'k9-rules-nm-resists-leech-chill-static',
      'k9-rules-hell-sorc-immunes-chill-static',
      'k9-rules-nm-hellforge',
      'k9-rules-hell-hellforge',
    ] as const) {
      const tr = loadOracleTrace(sorcName)
      const sawOverlay42 = tr.rows.some((r) =>
        (r.s2c ?? []).some((h) => h.startsWith('1101') && h.endsWith('2a00')),
      )
      const sawFreeze = tr.rows.some((r) => (r.st ?? []).some((s) => s[0] === 1 && s.includes(1)))
      expect(sawOverlay42, `${sorcName}: Frozen Armor overlay 42`).toBe(true)
      expect(sawFreeze, `${sorcName}: Frozen Armor STATE_FREEZE`).toBe(true)
    }
  })

  it('verifies Ruleset 4: NM/Hell leech (1/2 vs 1/3), chill duration (1/2 NM 163f vs 1/4 Hell 138f), and Static Field HP floors (33% NM vs 50% Hell)', () => {
    const nmTrace = loadOracleTrace('k9-rules-nm-resists-leech-chill-static')
    const nmHpCol = nmTrace.col(6)
    const nmMaxHpCol = nmTrace.col(7)
    // NM 1/2 chill on L3 monster uid=82: F1354..F1516 = exact 163 frames (natural expiry, alive mode=2 at F1517!).
    const nmCold82 = nmTrace.rows
      .filter((r) => (r.st ?? []).some((s) => s[0] === 1 && s[1] === 82 && s.includes(11)))
      .map((r) => r.frame)
    expect(nmCold82.length).toBe(163)
    const nm82AfterMode = nmTrace.rows.find((r) => r.frame === nmCold82[nmCold82.length - 1]! + 1)!.t1!.find((u) => u[0] === 82)![2]!
    expect(nm82AfterMode !== 0 && nm82AfterMode !== 12).toBe(true)

    // Hell 1/4 chill on L74 Arcane Sanctuary monster uid=19 (`c56:goatman4`): F296..F433 = exact 138 frames
    // (shorter than NM despite higher slvl; natural expiry, alive mode=4 at F434!).
    const hellTrace = loadOracleTrace('k9-rules-hell-sorc-immunes-chill-static')
    const hellHpCol = hellTrace.col(6)
    const hellMaxHpCol = hellTrace.col(7)
    const hellCold19 = hellTrace.rows
      .filter((r) => (r.st ?? []).some((s) => s[0] === 1 && s[1] === 19 && s.includes(11)))
      .map((r) => r.frame)
    expect(hellCold19.length).toBe(138)
    expect(hellCold19.length).toBeLessThan(nmCold82.length)
    const hell19AfterMode = hellTrace.rows.find((r) => r.frame === hellCold19[hellCold19.length - 1]! + 1)!.t1!.find((u) => u[0] === 19)![2]!
    expect(hell19AfterMode !== 0 && hell19AfterMode !== 12).toBe(true)

    // NM Static Field 33% floor on uid=86 (maxHp=168, floor33=55, floor50=84): drops strictly below
    // both 33% (42<=55) and Hell's 50% floor (<84); post-floor casts at F1324 & F1336 deal 0 dmg!
    const nmStatic86 = nmTrace.rows.filter(
      (r) => r.frame >= 1300 && (r.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 86 && (d.raw[7] ?? 0) > 0),
    )
    expect(nmStatic86.length).toBeGreaterThanOrEqual(2)
    const lastNm86Row = nmStatic86[nmStatic86.length - 1]!
    const lastNm86 = lastNm86Row.t1!.find((u) => u[0] === 86)!
    expect(lastNm86[nmMaxHpCol]! >> 8).toBe(168)
    expect(lastNm86[nmHpCol]! >> 8).toBe(42)
    expect(lastNm86[nmHpCol]! >> 8).toBeLessThanOrEqual(Math.floor((168 * 33) / 100))
    expect(lastNm86[nmHpCol]! >> 8).toBeLessThan(Math.floor((168 * 50) / 100))
    expect(nmTrace.rows.find((r) => r.frame === 1324)?.in?.some((x) => x[1].startsWith('0c'))).toBe(true)
    expect(nmTrace.rows.find((r) => r.frame === 1336)?.in?.some((x) => x[1].startsWith('0c'))).toBe(true)
    expect(
      nmTrace.rows.filter((r) => r.frame > lastNm86Row.frame && (r.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 86 && (d.raw[7] ?? 0) > 0)).length,
    ).toBe(0)

    // Hell Static Field 50% floor on uid=62 (maxHp=1608, floor50=804, floor33=530): 3 hits
    // (F963->1206, F972->909, F981->687: <=804 AND strictly >530 NM floor!), followed by 2 extra
    // Static Field casts (F986, F995) dealing exact 0 lightning dmg!
    const hellStatic62 = hellTrace.rows.filter((r) =>
      (r.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 62 && (d.raw[7] ?? 0) > 0),
    )
    expect(hellStatic62.length).toBe(3)
    const lastHell62Row = hellStatic62[2]!
    const lastHell62 = lastHell62Row.t1!.find((u) => u[0] === 62)!
    expect(lastHell62[hellMaxHpCol]! >> 8).toBe(1608)
    expect(lastHell62[hellHpCol]! >> 8).toBe(687)
    expect(lastHell62[hellHpCol]! >> 8).toBeLessThanOrEqual(Math.floor((1608 * 50) / 100))
    expect(lastHell62[hellHpCol]! >> 8).toBeGreaterThan(Math.floor((1608 * 33) / 100))
    const postFloorHellCasts = hellTrace.rows.filter(
      (r) => r.frame > lastHell62Row.frame && (r.in ?? []).some((x) => x[1].startsWith('0c')),
    )
    expect(postFloorHellCasts.length).toBeGreaterThanOrEqual(2)
    expect(
      hellTrace.rows.filter((r) => r.frame > lastHell62Row.frame && (r.dmg ?? []).some((d) => d.att[0] === 0 && d.def[1] === 62 && (d.raw[7] ?? 0) > 0)).length,
    ).toBe(0)

    // NM 1/2 life leech: F1562 phys hit 21,378 -> exact +1,496 raw HP (`7% = 14% / 2`, `trunc(21378*7/100) = 1496`).
    const nmF1561Hp = nmTrace.rows.find((r) => r.frame === 1561)!.t0!.find((u) => u[0] === 1)![nmHpCol]!
    const nmF1562Hp = nmTrace.rows.find((r) => r.frame === 1562)!.t0!.find((u) => u[0] === 1)![nmHpCol]!
    expect(nmF1562Hp - nmF1561Hp).toBe(1496)

    // Hell 1/3 life leech: F545 phys hit 166,799 -> exact +14,438 raw HP (`trunc((26<<6)/3) = 554`, `166799*554/6400 = 14438`).
    const palTrace = loadOracleTrace('k9-rules-hell-pal-conviction-leech')
    const palHpCol = palTrace.col(6)
    const palF544Hp = palTrace.rows.find((r) => r.frame === 544)!.t0!.find((u) => u[0] === 1)![palHpCol]!
    const palF545Hp = palTrace.rows.find((r) => r.frame === 545)!.t0!.find((u) => u[0] === 1)![palHpCol]!
    expect(palF545Hp - palF544Hp).toBe(14438)
  })

  it('verifies Ruleset 5: exact Death XP penalty (5% NM, 10% Hell, base-XP clamp) and exact 75% corpse XP recovery', () => {
    for (const tc of [
      {
        name: 'k9-rules-nm-death-xp-corpse',
        startExp: 30_538_805,
        postDeathExp: 30_387_677,
        expectedLoss: 151_128,      // 5% of Lv45->Lv46 delta (3,022,566)
        expectedRecovery: 113_346,  // 75% of 151,128
        endExp: 30_501_023,
      },
      {
        name: 'k9-rules-hell-death-xp-corpse',
        startExp: 461_077_369,
        postDeathExp: 457_067_125,
        expectedLoss: 4_010_244,    // 10% of Lv75->Lv76 delta (481,128,591 - 441,026,148 = 40,102,443)
        expectedRecovery: 3_007_650,// trunc(4,010,244 / 100) * 75 (exact D2Game:0x6FC9941D..0x6FC99468 order)
        endExp: 460_074_775,
      },
    ] as const) {
      const tr = loadOracleTrace(tc.name)
      const expCol = tr.col(13)
      const plrExps: number[] = []
      let corpseExp = -1
      let sawC2s41 = false
      let sawC2s13 = false
      for (const r of tr.rows) {
        for (const u of r.t0 ?? []) {
          if (u[0] === 1) {
            if (plrExps.length === 0 || plrExps[plrExps.length - 1] !== u[expCol]) {
              plrExps.push(u[expCol]!)
            }
          } else if (corpseExp < 0 && u[2] === 17) {
            corpseExp = u[expCol]!
          }
        }
        for (const inp of r.in ?? []) {
          if (inp[1].startsWith('41')) sawC2s41 = true
          if (inp[1].startsWith('13')) sawC2s13 = true
        }
      }
      expect(sawC2s41, `${tc.name}: C2S 0x41 respawn`).toBe(true)
      expect(sawC2s13, `${tc.name}: C2S 0x13 corpse click`).toBe(true)
      expect(plrExps, `${tc.name}: XP transition`).toEqual([tc.startExp, tc.postDeathExp, tc.endExp])
      expect(tc.startExp - tc.postDeathExp).toBe(tc.expectedLoss)
      expect(corpseExp).toBe(tc.expectedRecovery)
      expect(tc.endExp - tc.postDeathExp).toBe(tc.expectedRecovery)
    }

    // Hell level-base XP floor clamp (zero de-leveling) in live 1.13c DLL (`k9-rules-hell-nec-curses-break` F1240):
    const necTrace = loadOracleTrace('k9-rules-hell-nec-curses-break')
    const necExpCol = necTrace.col(13)
    const necLvlCol = necTrace.col(12)
    const deathRow = necTrace.rows.find((r) => (r.t0 ?? []).some((u) => u[0] === 1 && u[2] === 0))!
    const deadNec = deathRow.t0!.find((u) => u[0] === 1)!
    expect(deadNec[necLvlCol]).toBe(85)
    expect(deadNec[necExpCol]).toBe(1_050_299_748) // clamped at baseExp + 1 (D2Game:0x6FC577B2: lea edi,[ebx+1], no de-level!)
  })

  it('verifies Ruleset 6: NM (r12..r22) and Hell (r15..r25) Hellforge (A4Q2) smash, gems, rune tier, and quest completion', () => {
    for (const tc of [
      { name: 'k9-rules-nm-hellforge', minRune: 12, maxRune: 22, expectedRune: 'r14' },
      { name: 'k9-rules-hell-hellforge', minRune: 15, maxRune: 25, expectedRune: 'r17' },
    ] as const) {
      const tr = loadOracleTrace(tc.name)
      const smashRow = tr.rows.find((r) => (r.s2c ?? []).includes('890e'))
      expect(smashRow, `${tc.name}: S2C 0x89 0x0E smash event`).toBeDefined()
      const f890e = smashRow!.frame

      const all28 = tr.rows.flatMap((r) => (r.s2c ?? []).filter((h) => h.startsWith('28') && h.length === 206))
      expect(all28.length).toBeGreaterThan(0)
      const w27Seq = all28.map((h) => readQuestWordFromS2c0x28(h, 27))
      expect(w27Seq, `${tc.name}: A4Q2 w27 reaches 0x2002 on smash`).toContain(0x2002)
      expect(w27Seq[w27Seq.length - 1], `${tc.name}: A4Q2 w27 completes to 0x2001`).toBe(0x2001)

      // Decode strictly post-smash (`r.frame >= f890e`) S2C 0x9C ground drops (`9c00` / `9c02`)!
      const droppedCodes: string[] = []
      for (const r of tr.rows) {
        if (r.frame < f890e) continue
        for (const h of r.s2c ?? []) {
          if (!h.startsWith('9c00') && !h.startsWith('9c02')) continue
          const ev = decode0x9C0x9DItemAction(hexToBytes(h), tables)
          if (ev.type === 'ItemEvent') {
            droppedCodes.push(ev.item.code.trim())
          }
        }
      }
      const runes = droppedCodes.filter((c) => /^r\d\d$/.test(c))
      expect(runes, `${tc.name}: dropped runes`).toContain(tc.expectedRune)
      const runeNum = Number.parseInt(tc.expectedRune.slice(1), 10)
      expect(runeNum).toBeGreaterThanOrEqual(tc.minRune)
      expect(runeNum).toBeLessThanOrEqual(tc.maxRune)
      // At least 3 real D2 gems dropped by Hellforge (chipped/flawed/normal/flawless/perfect gems & skulls, excluding gold).
      const gemSet = new Set([
        'gcv', 'gfv', 'gsv', 'gzv', 'gpv', // amethyst
        'gcy', 'gfy', 'gsy', 'gly', 'gpy', // topaz
        'gcb', 'gfb', 'gsb', 'glb', 'gpb', // sapphire
        'gcg', 'gfg', 'gsg', 'glg', 'gpg', // emerald
        'gcr', 'gfr', 'gsr', 'glr', 'gpr', // ruby
        'gcw', 'gfw', 'gsw', 'glw', 'gpw', // diamond
        'skc', 'skf', 'sku', 'skl', 'skz', // skull
      ])
      const gems = droppedCodes.filter((c) => gemSet.has(c))
      expect(gems.length, `${tc.name}: Hellforge gems`).toBeGreaterThanOrEqual(3)
    }
  })

  it('verifies Ruleset 7: NM (<40, Lv35) and Hell (<60, Lv55) Ancients (A5Q5) level-guard refusals on L120', () => {
    for (const tc of [
      { name: 'k9-rules-nm-ancients-guard', expectedLevel: 35, minReqLevel: 40 },
      { name: 'k9-rules-hell-ancients-guard', expectedLevel: 55, minReqLevel: 60 },
    ] as const) {
      const tr = loadOracleTrace(tc.name)
      const lvlCol = tr.col(12)
      const visitedLevels = new Set<number>()
      let plrLevel = -1
      for (const r of tr.rows) {
        for (const u of r.t0 ?? []) {
          if (u[0] === 1) {
            if (plrLevel < 0) plrLevel = u[lvlCol]!
            visitedLevels.add(u[7]!)
          }
        }
      }
      expect(plrLevel).toBe(tc.expectedLevel)
      expect(plrLevel).toBeLessThan(tc.minReqLevel)
      expect(visitedLevels.has(120), `${tc.name}: reached L120 Arreat Summit`).toBe(true)
      expect(visitedLevels.has(128), `${tc.name}: blocked from L128 WSK L1`).toBe(false)

      // Level-guard proof (`D2Game:0x6FC77750` `baseLevel < (diff+1)*20` refuses `0x0008` so `w39 === 0`
      // on both entry & post-altar; WSK Gate `Obj 547` emits S2C 0x2C refusal sound `0x13`; Altar
      // `Obj 546` emits altar-activated alert `0x5d 2300030000` and awakens `540..542` without enabling A5Q5).
      expect(tr.rows.some((r) => (r.s2c ?? []).includes('2c00010000001300')), `${tc.name}: Gate 547 refusal sound 0x13`).toBe(true)
      expect(tr.rows.some((r) => (r.s2c ?? []).includes('5d2300030000')), `${tc.name}: Altar 546 activated 0x5D state=3`).toBe(true)
      const spawnedAncients = new Set(
        tr.rows.flatMap((r) => (r.t1 ?? []).map((u) => u[1]!).filter((c) => c === 540 || c === 541 || c === 542)),
      )
      expect([...spawnedAncients].sort(), `${tc.name}: Ancients 540..542 spawned`).toEqual([540, 541, 542])
      const all28 = tr.rows.flatMap((r) => (r.s2c ?? []).filter((h) => h.startsWith('28') && h.length === 206))
      expect(all28.length).toBeGreaterThan(0)
      for (const h of all28) {
        expect(readQuestWordFromS2c0x28(h, 39), `${tc.name}: w39 stays 0 throughout`).toBe(0)
      }
    }
  })
})
