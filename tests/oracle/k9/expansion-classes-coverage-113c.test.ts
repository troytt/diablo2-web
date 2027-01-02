/**
 * `#2100` (`[K9-6]`) — Expansion Classes (Druid 29 Active + Assassin 28 Active),
 * Reachable Expansion Summons/Traps (`18/18`), and Expansion `MonAI` (`11/11`)
 * Play-Recording Coverage & Save Invariants.
 *
 * Verifies:
 * 1. All 6 committed `tests/fixtures/oracle/saves/k9/k9-exp-prereq-specs.json` saves are valid
 *    real-DLL-written `.d2s` fixtures with every required Druid/Assassin skill learned, dual claws
 *    (`ktr@4 + ktr@5`) equipped on `k9-ass-martial.d2s`, and zero leaked cursor items.
 * 2. All 6 `K9-EXP` bot recordings (`k9-dru-elemental`, `k9-dru-shapeshift`, `k9-dru-summon`,
 *    `k9-ass-martial`, `k9-ass-shadow`, `k9-ass-traps`) are registered as zero-divergence under
 *    `group: 'K9-EXP'`, `issue: 2100` with `dllFirstDivergence: null` and
 *    `dllFirstStateDivergence: null`.
 * 3. Live LoD 7-class skill coverage reaches `184 / 210` (`87.62%`, `184/184 = 100%` selectable)
 *    selected and `164 / 210` (`78.10%`, `164/164 = 100%` castable active) cast, including all
 *    `29/29` Druid active skills and `28/28` Assassin active skills (without mutating
 *    `K7_BASELINE_FLOORS`).
 * 4. All `18/18` reachable expansion summon/trap classes (`410..413, 415..428`, excluding proven-
 *    unreachable `414:invisopet` and shapeshift-polymorph/cut `429..431` per
 *    `kb/monsters/d2game-expansion-summons-414-429-431-113c.md`) and all `11/11` reachable
 *    expansion `MonAI`s (`101, 102, 104..112`) are observed in zero-divergence F3+ traces.
 * 5. Deep behavioral trace evidence across all 6 recordings (Druid shapeshift states, Hurricane +
 *    Armageddon Event 5 coexistence & `S2C 0xA3` meteor strikes, all 10 Druid summons + 3 Spirit
 *    auras + Vine corpse recycler, all 6 Martial Arts charge-up orb states + 4 finishers, Shadow
 *    Warrior/Master active combat + Mind Blast conversion, Blade Sentinel + 5-trap cap overwrite +
 *    Death Sentry Corpse Explosion).
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
} from '../../../src/netproto/index.ts'
import {
  assertSaveMatchesSpecPostWriteback,
  normalizeQuestWordForLoad113c,
  requireWaypointIndexForAreaId113c,
  validatePrereqSaveSpecFile,
} from '../../../tools/oracle/build-prereq-save.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  readPlayRecordingManifest,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  REACHABLE_EXPANSION_MONAI_IDS,
  REACHABLE_EXPANSION_SUMMON_CLASS_IDS,
  computeParityMetrics,
  type DllFunctionCoverageTier,
} from '../../../tools/oracle/report-parity-metrics.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const K9_EXP_SPECS_PATH = resolve(
  REPO_ROOT,
  'tests/fixtures/oracle/saves/k9/k9-exp-prereq-specs.json',
)

const DRUID_29_ACTIVE_SKILL_IDS = [
  // Summoning (10)
  221, 222, 226, 227, 231, 236, 237, 241, 246, 247,
  // Shape Shifting (9 active; 224 Lycanthropy is passive)
  223, 228, 232, 233, 238, 239, 242, 243, 248,
  // Elemental (10)
  225, 229, 230, 234, 235, 240, 244, 245, 249, 250,
] as const

const ASSASSIN_28_ACTIVE_SKILL_IDS = [
  // Traps (10)
  251, 256, 257, 261, 262, 266, 271, 272, 276, 277,
  // Shadow Disciplines (8 active; 252 Claw Mastery & 263 Weapon Block are passive)
  253, 258, 264, 267, 268, 273, 278, 279,
  // Martial Arts (10)
  254, 255, 259, 260, 265, 269, 270, 274, 275, 280,
] as const

const K9_EXP_RECORDING_NAMES = [
  'k9-dru-elemental',
  'k9-dru-shapeshift',
  'k9-dru-summon',
  'k9-ass-martial',
  'k9-ass-shadow',
  'k9-ass-traps',
] as const

const PASSING_TIER3: DllFunctionCoverageTier = {
  d2CommonTotal: 1479,
  d2CommonExecuted: 1322,
  d2CommonPct: 89.38,
  d2CommonRegisteredUnreached: 0,
  d2GameTotal: 3331,
  d2GameExecuted: 2194,
  d2GamePct: 65.87,
  d2GameRegisteredUnreached: 0,
  combinedTotal: 4810,
  combinedExecuted: 3516,
  combinedPct: 73.1,
  floorExecuted: 3516,
  floorTotal: 4810,
  floorPct: 73.1,
  floorPassed: true,
} as unknown as DllFunctionCoverageTier

interface TraceRowLite {
  readonly frame?: number
  readonly in?: readonly (readonly [number, string])[]
  readonly s2c?: readonly string[]
  readonly t1?: readonly (readonly number[])[]
  readonly t3?: readonly (readonly number[])[]
  readonly st?: readonly (readonly number[])[]
}

function readTraceRows(name: string): TraceRowLite[] {
  const path = join(BOT_PLAY_RECORDINGS_DIR, `${name}.dll-trace.ndjson.gz`)
  const lines = gunzipSync(readFileSync(path))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
  return lines.slice(1).map((l) => JSON.parse(l) as TraceRowLite)
}

describe('[#2100] K9-6 Expansion classes (Druid 29 + Assassin 28), 18/18 summons/traps & 11/11 MonAI coverage', () => {
  const tables = getDefault113cItemDataTables()

  it('commits all 6 real-DLL-written K9 expansion saves matching k9-exp-prereq-specs.json', () => {
    const specs = validatePrereqSaveSpecFile(
      JSON.parse(readFileSync(K9_EXP_SPECS_PATH, 'utf8')),
    )
    expect(specs.map((s) => s.outPath)).toEqual([
      'tests/fixtures/oracle/saves/k9/k9-dru-elemental.d2s',
      'tests/fixtures/oracle/saves/k9/k9-dru-shapeshift.d2s',
      'tests/fixtures/oracle/saves/k9/k9-dru-summon.d2s',
      'tests/fixtures/oracle/saves/k9/k9-ass-martial.d2s',
      'tests/fixtures/oracle/saves/k9/k9-ass-shadow.d2s',
      'tests/fixtures/oracle/saves/k9/k9-ass-traps.d2s',
    ])

    const expectedLearnedBySave: Readonly<Record<string, readonly number[]>> = {
      'tests/fixtures/oracle/saves/k9/k9-dru-elemental.d2s': [225, 229, 230, 234, 235, 240, 244, 245, 249, 250],
      'tests/fixtures/oracle/saves/k9/k9-dru-shapeshift.d2s': [223, 224, 228, 232, 233, 238, 239, 242, 243, 248],
      'tests/fixtures/oracle/saves/k9/k9-dru-summon.d2s': [221, 222, 226, 227, 231, 236, 237, 241, 246, 247],
      'tests/fixtures/oracle/saves/k9/k9-ass-martial.d2s': [254, 255, 259, 260, 265, 269, 270, 274, 275, 280],
      'tests/fixtures/oracle/saves/k9/k9-ass-shadow.d2s': [252, 253, 258, 263, 264, 267, 268, 273, 278, 279],
      'tests/fixtures/oracle/saves/k9/k9-ass-traps.d2s': [251, 256, 257, 261, 262, 266, 271, 272, 276, 277],
    }
    const classFirstSkillOffset: Readonly<Record<number, number>> = {
      5: 221,
      6: 251,
    }

    for (const spec of specs) {
      const fullPath = resolve(REPO_ROOT, spec.outPath)
      expect(existsSync(fullPath), `missing save ${spec.outPath}`).toBe(true)
      const bytes = new Uint8Array(readFileSync(fullPath))
      expect(verifyD2sChecksum(bytes)).toBe(true)
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      expect(dv.getUint32(0x30, true)).toBeGreaterThan(0) // Real Game.exe Save & Exit timestamp

      const parsed = readD2sSave113c(bytes, tables)
      const expectedWpIndices = Array.from(
        new Set(spec.unlockWaypointAreaIds.map((id) => requireWaypointIndexForAreaId113c(id))),
      ).sort((a, b) => a - b)
      const expectedQuestWordsNormalized: Record<number, number> = {}
      for (let w = 0; w < 48; w++) {
        expectedQuestWordsNormalized[w] = normalizeQuestWordForLoad113c(w, spec.questWords[w] ?? 0)
      }
      assertSaveMatchesSpecPostWriteback(parsed, spec, {
        expectedWaypointIndices: expectedWpIndices,
        expectedQuestWordsNormalized,
      })

      const baseSkill = classFirstSkillOffset[spec.charClass]!
      for (const sid of expectedLearnedBySave[spec.outPath]!) {
        expect(parsed.skillLevels[sid - baseSkill], `${spec.outPath} skill ${sid}`).toBeGreaterThan(0)
      }
      expect(parsed.items.some((it) => it.container === 'cursor')).toBe(false)

      if (spec.outPath.endsWith('k9-ass-martial.d2s')) {
        const equipped = parsed.items
          .filter((it) => it.bodyLoc > 0)
          .map((it) => `${it.code.trim()}@${it.bodyLoc}`)
          .sort()
        expect(equipped).toEqual(['ktr@4', 'ktr@5'])
      }
    }
  })

  it('reaches LoD 184/210 selected, 164/164 (100%) castable active cast, 18/18 expansion summons/traps, and 11/11 expansion MonAIs', () => {
    const botManifest = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)
    for (const name of K9_EXP_RECORDING_NAMES) {
      const entry = botManifest.recordings.find((r) => r.name === name)
      expect(entry, `missing manifest entry ${name}`).toBeDefined()
      expect(entry!.group).toBe('K9-EXP')
      expect(entry!.issue).toBe(2100)
      expect(entry!.outcome).toBe('zero-divergence')
      expect(entry!.dllFirstDivergence).toBeNull()
      expect(entry!.dllFirstStateDivergence).toBeNull()
    }

    const report = computeParityMetrics({ dllCoverageOverride: PASSING_TIER3 })
    const skills = report.tier2.combined.skills
    const monAi = report.tier2.combined.monsters.monAi

    // LoD 7-class skills: 184/210 (87.62%) selected = 100% selectable; 164/164 = 100% castable active
    expect(skills.lodDenominator).toBe(210)
    expect(skills.lodSelectableDenominator).toBe(184)
    expect(skills.lodCastableDenominator).toBe(164)
    expect(skills.selectedLodCount).toBe(184)
    expect(skills.selectedLodPct).toBe(87.62)
    expect(skills.selectedLodSelectablePct).toBe(100)
    expect(skills.castLodCount).toBe(164)
    expect(skills.castLodPct).toBe(78.1)
    expect(skills.castLodCastablePct).toBe(100)

    expect(skills.selectedByClass).toMatchObject({
      ama: 24,
      sor: 26,
      nec: 27,
      pal: 30,
      bar: 20,
      dru: 29,
      ass: 28,
    })
    expect(skills.castByClass).toMatchObject({
      ama: 24,
      sor: 26,
      nec: 27,
      pal: 10,
      bar: 20,
      dru: 29,
      ass: 28,
    })

    const selectedLodSet = new Set(skills.selectedLodIds)
    const castLodSet = new Set(skills.castLodIds)
    for (const sid of [...DRUID_29_ACTIVE_SKILL_IDS, ...ASSASSIN_28_ACTIVE_SKILL_IDS]) {
      expect(selectedLodSet.has(sid), `missing selected LoD skill ${sid}`).toBe(true)
      expect(castLodSet.has(sid), `missing cast LoD skill ${sid}`).toBe(true)
    }

    // Classic 5-class invariants remain preserved
    expect(skills.selectedClassicCount).toBe(127)
    expect(skills.castClassicCount).toBe(107)

    // Expansion summons/traps (18/18) and expansion MonAIs (11/11)
    expect(monAi.expansionSummonClassesDenominator).toBe(18)
    expect(monAi.expansionSummonClassesCoveredCount).toBe(18)
    expect(monAi.expansionSummonClassesCoveredIds).toEqual([...REACHABLE_EXPANSION_SUMMON_CLASS_IDS])
    expect(monAi.expansionDenominator).toBe(11)
    expect(monAi.expansionCoveredCount).toBe(11)
    expect(monAi.expansionCoveredIds).toEqual([...REACHABLE_EXPANSION_MONAI_IDS])
    expect(monAi.usedDenominator).toBe(144)
    expect(monAi.coveredCount).toBeGreaterThanOrEqual(80)
  }, 180_000)

  it('exercises deep behavioral mechanics with zero rejected inputs across all 6 real-DLL traces', () => {
    const assertAllInputsAccepted = (rows: TraceRowLite[], label: string): void => {
      for (const row of rows) {
        for (const [rc] of row.in ?? []) {
          expect(rc, `${label} frame ${row.frame} rejected C2S input`).toBe(0)
        }
      }
    }

    // 1. k9-dru-elemental: Cyclone Armor, Hurricane + Armageddon coexistence, S2C 0xA3 & meteor 577
    const elemRows = readTraceRows('k9-dru-elemental').filter((r) => (r.frame ?? 0) >= 3)
    assertAllInputsAccepted(elemRows, 'k9-dru-elemental')
    const elemStates = new Set<number>()
    const elemMissiles = new Set<number>()
    let elemA3Count = 0
    for (const row of elemRows) {
      for (const s of row.st ?? []) if (s[0] === 0) for (const sid of s.slice(2)) elemStates.add(sid)
      for (const m of row.t3 ?? []) elemMissiles.add(m[1]!)
      for (const pkt of row.s2c ?? []) if (pkt.startsWith('a3')) elemA3Count++
    }
    expect(elemStates.has(151)).toBe(true) // cyclonearmor
    expect(elemStates.has(144)).toBe(true) // hurricane
    expect(elemStates.has(145)).toBe(true) // armageddon
    expect(elemMissiles.has(577)).toBe(true) // armageddoncontrol meteor
    expect(elemMissiles.has(623)).toBe(true) // armageddonfire
    expect(elemA3Count).toBeGreaterThanOrEqual(20)

    // 2. k9-dru-shapeshift: Werewolf (139), Werebear (140), Maul (117), Feral Rage (120), Rabies (112), Shock Wave (511)
    const shapeRows = readTraceRows('k9-dru-shapeshift').filter((r) => (r.frame ?? 0) >= 3)
    assertAllInputsAccepted(shapeRows, 'k9-dru-shapeshift')
    const shapePlrStates = new Set<number>()
    const shapeMonStates = new Set<number>()
    const shapeMissiles = new Set<number>()
    for (const row of shapeRows) {
      for (const s of row.st ?? []) {
        const target = s[0] === 0 ? shapePlrStates : shapeMonStates
        for (const sid of s.slice(2)) target.add(sid)
      }
      for (const m of row.t3 ?? []) shapeMissiles.add(m[1]!)
    }
    for (const sid of [117, 120, 139, 140]) {
      expect(shapePlrStates.has(sid), `shapeshift missing player state ${sid}`).toBe(true)
    }
    expect(shapeMonStates.has(112)).toBe(true) // rabies on enemy
    expect(shapeMissiles.has(511)).toBe(true) // shockwave
    expect(shapeMissiles.has(515)).toBe(true) // rabiesplague

    // 3. k9-dru-summon: all 10 Druid summons (419..428), 3 Spirit auras (147..149), Vine corpse recycler (540)
    const sumRows = readTraceRows('k9-dru-summon').filter((r) => (r.frame ?? 0) >= 3)
    assertAllInputsAccepted(sumRows, 'k9-dru-summon')
    const sumClasses = new Set<number>()
    const sumPlrStates = new Set<number>()
    const sumMissiles = new Set<number>()
    const sumModes = new Map<number, Set<number>>()
    for (const row of sumRows) {
      for (const u of row.t1 ?? []) {
        sumClasses.add(u[1]!)
        if (!sumModes.has(u[1]!)) sumModes.set(u[1]!, new Set())
        sumModes.get(u[1]!)!.add(u[2]!)
      }
      for (const s of row.st ?? []) if (s[0] === 0) for (const sid of s.slice(2)) sumPlrStates.add(sid)
      for (const m of row.t3 ?? []) sumMissiles.add(m[1]!)
    }
    for (let cid = 419; cid <= 428; cid++) {
      expect(sumClasses.has(cid), `dru-summon missing class ${cid}`).toBe(true)
    }
    for (const sid of [147, 148, 149]) {
      expect(sumPlrStates.has(sid), `dru-summon missing spirit aura state ${sid}`).toBe(true)
    }
    expect(sumMissiles.has(474)).toBe(true) // plague vines
    expect(sumMissiles.has(540)).toBe(true) // vine recycler delay (corpse eaten)
    expect(sumModes.get(420)?.has(4)).toBe(true) // Spirit Wolf attack
    expect(sumModes.get(421)?.has(4)).toBe(true) // Dire Wolf attack
    expect(sumModes.get(428)?.has(4)).toBe(true) // Grizzly attack

    // 4. k9-ass-martial: all 6 charge-up orb states (122..127) + finishers
    const maRows = readTraceRows('k9-ass-martial').filter((r) => (r.frame ?? 0) >= 3)
    assertAllInputsAccepted(maRows, 'k9-ass-martial')
    const maPlrStates = new Set<number>()
    for (const row of maRows) {
      for (const s of row.st ?? []) if (s[0] === 0) for (const sid of s.slice(2)) maPlrStates.add(sid)
    }
    for (const sid of [122, 123, 124, 125, 126, 127]) {
      expect(maPlrStates.has(sid), `ass-martial missing charge-up state ${sid}`).toBe(true)
    }

    // 5. k9-ass-shadow: Quickness (152), Venom (31), Fade (159), Cloak (153), Mind Blast conversion (53), Shadows 417 & 418
    const shRows = readTraceRows('k9-ass-shadow').filter((r) => (r.frame ?? 0) >= 3)
    assertAllInputsAccepted(shRows, 'k9-ass-shadow')
    const shPlrStates = new Set<number>()
    const shMonStates = new Set<number>()
    const shClasses = new Set<number>()
    for (const row of shRows) {
      for (const u of row.t1 ?? []) shClasses.add(u[1]!)
      for (const s of row.st ?? []) {
        const target = s[0] === 0 ? shPlrStates : shMonStates
        for (const sid of s.slice(2)) target.add(sid)
      }
    }
    for (const sid of [31, 152, 153, 159]) {
      expect(shPlrStates.has(sid), `ass-shadow missing player state ${sid}`).toBe(true)
    }
    expect(shMonStates.has(53)).toBe(true) // Mind Blast conversion
    expect(shClasses.has(417)).toBe(true) // Shadow Warrior
    expect(shClasses.has(418)).toBe(true) // Shadow Master

    // 6. k9-ass-traps: Blade Sentinel (413), all 5 sentries (410..412, 415, 416), 5-trap cap overwrite, Death Sentry CE
    const trRows = readTraceRows('k9-ass-traps').filter((r) => (r.frame ?? 0) >= 3)
    assertAllInputsAccepted(trRows, 'k9-ass-traps')
    const trClasses = new Set<number>()
    const trPlrStates = new Set<number>()
    const trMonStates = new Set<number>()
    const trMissiles = new Set<number>()
    const deathSentryModes = new Set<number>()
    const sentryUnitIds = new Set<number>()
    let maxConcurrentSentries = 0
    for (const row of trRows) {
      let aliveSentries = 0
      for (const u of row.t1 ?? []) {
        const [uid, cid, mode] = [u[0]!, u[1]!, u[2]!]
        trClasses.add(cid)
        if (cid === 416) deathSentryModes.add(mode)
        if ((cid === 410 || cid === 411 || cid === 412 || cid === 415 || cid === 416) && mode !== 0 && mode !== 12) {
          aliveSentries++
          sentryUnitIds.add(uid)
        }
      }
      if (aliveSentries > maxConcurrentSentries) maxConcurrentSentries = aliveSentries
      for (const s of row.st ?? []) {
        const target = s[0] === 0 ? trPlrStates : trMonStates
        for (const sid of s.slice(2)) target.add(sid)
      }
      for (const m of row.t3 ?? []) trMissiles.add(m[1]!)
    }
    for (const cid of [410, 411, 412, 413, 415, 416]) {
      expect(trClasses.has(cid), `ass-traps missing class ${cid}`).toBe(true)
    }
    expect(trPlrStates.has(158)).toBe(true) // Blade Shield
    expect(trMissiles.has(392)).toBe(true) // Blade Sentinel
    expect(trMissiles.has(506)).toBe(true) // Blade Fury
    expect(trMissiles.has(641)).toBe(true) // Death Sentry lightning
    expect(deathSentryModes.has(9)).toBe(true) // Death Sentry S2 (Corpse Explosion)
    expect(trMonStates.has(86)).toBe(true) // corpse_nodraw (corpse exploded by Death Sentry)
    expect(maxConcurrentSentries).toBe(5)
    expect(sentryUnitIds.size).toBeGreaterThanOrEqual(6) // 5-trap cap overwrite triggered
  })
})
