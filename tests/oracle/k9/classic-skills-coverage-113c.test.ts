/**
 * `#2099` (`[K9-5]`) — Classic 5-Class Active Skill Play-Recording Coverage & Save Invariants.
 *
 * Verifies:
 * 1. All 3 committed `tests/fixtures/oracle/saves/k9/k9-skills-prereq-specs.json` saves are valid
 *    real-DLL-written `.d2s` fixtures with every required skill learned and gear equipped.
 * 2. All 3 `K9-SKILLS` bot recordings (`k9-ama-bow-skills`, `k9-pal-combat-skills`,
 *    `k9-bar-double-throw`) are registered as zero-divergence under `group: 'K9-SKILLS'`, `issue: 2099`.
 * 3. Live Classic 5-class skill coverage reaches `127 / 150` (`84.67%`) selected (`107` active +
 *    `20` Paladin auras) and `107 / 150` (`71.33%`, `107 / 107 = 100%` castable active) cast,
 *    with every one of the 20 previously missing Classic active skills observed in both
 *    `selectedClassicIds` and `castClassicIds` (without mutating `K7_BASELINE_FLOORS`).
 * 4. Behavioral trace evidence for projectile collisions, freeze/stun/delay/Holy Shield buff,
 *    Conversion state + 400-frame `0x6FCB14F0` `fpRemove` expiry, and dual-hand throwing weapon
 *    quantity decrements.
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
  computeParityMetrics,
  type DllFunctionCoverageTier,
} from '../../../tools/oracle/report-parity-metrics.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const K9_SKILLS_SPECS_PATH = resolve(
  REPO_ROOT,
  'tests/fixtures/oracle/saves/k9/k9-skills-prereq-specs.json',
)

const MISSING_20_CLASSIC_ACTIVE_SKILL_IDS = [
  // Amazon Bow (10)
  6, 7, 11, 12, 16, 21, 22, 26, 27, 31,
  // Paladin Combat (9)
  96, 97, 101, 107, 111, 112, 116, 117, 121,
  // Barbarian Double Throw (1)
  140,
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
  readonly t3?: readonly (readonly number[])[]
  readonly t4?: readonly (readonly number[])[]
  readonly st?: readonly (readonly number[])[]
  readonly dot?: readonly (readonly number[])[]
  readonly dmg?: readonly (readonly number[])[]
}

function readTraceRows(name: string): TraceRowLite[] {
  const path = join(BOT_PLAY_RECORDINGS_DIR, `${name}.dll-trace.ndjson.gz`)
  const lines = gunzipSync(readFileSync(path))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
  return lines.slice(1).map((l) => JSON.parse(l) as TraceRowLite)
}

describe('[#2099] K9-5 Classic 5-class active skill saves, recordings, and 100% active coverage', () => {
  const tables = getDefault113cItemDataTables()

  it('commits all 3 real-DLL-written K9 classic skill saves matching k9-skills-prereq-specs.json', () => {
    const specs = validatePrereqSaveSpecFile(
      JSON.parse(readFileSync(K9_SKILLS_SPECS_PATH, 'utf8')),
    )
    expect(specs.map((s) => s.outPath)).toEqual([
      'tests/fixtures/oracle/saves/k9/k9-ama-bow.d2s',
      'tests/fixtures/oracle/saves/k9/k9-pal-combat.d2s',
      'tests/fixtures/oracle/saves/k9/k9-bar-double-throw.d2s',
    ])

    const expectedLearnedBySave: Readonly<Record<string, readonly number[]>> = {
      'tests/fixtures/oracle/saves/k9/k9-ama-bow.d2s': [6, 7, 11, 12, 16, 21, 22, 26, 27, 31],
      'tests/fixtures/oracle/saves/k9/k9-pal-combat.d2s': [96, 97, 101, 106, 107, 111, 112, 116, 117, 121],
      'tests/fixtures/oracle/saves/k9/k9-bar-double-throw.d2s': [126, 133, 140],
    }
    const classFirstSkillOffset: Readonly<Record<number, number>> = {
      0: 6,
      3: 96,
      4: 126,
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
      // No leaked cursor items in any authored save.
      expect(parsed.items.some((it) => it.container === 'cursor')).toBe(false)
    }
  })

  it('reaches 127/150 Classic selected and 107/107 (100%) Classic castable active skills cast across zero-divergence traces', () => {
    const botManifest = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)
    for (const name of ['k9-ama-bow-skills', 'k9-pal-combat-skills', 'k9-bar-double-throw']) {
      const entry = botManifest.recordings.find((r) => r.name === name)
      expect(entry, `missing manifest entry ${name}`).toBeDefined()
      expect(entry!.group).toBe('K9-SKILLS')
      expect(entry!.issue).toBe(2099)
      expect(entry!.outcome).toBe('zero-divergence')
      expect(entry!.dllFirstDivergence).toBeNull()
      expect(entry!.dllFirstStateDivergence).toBeNull()
    }

    const report = computeParityMetrics({ dllCoverageOverride: PASSING_TIER3 })
    const skills = report.tier2.combined.skills

    expect(skills.classicDenominator).toBe(150)
    expect(skills.selectedClassicCount).toBe(127)
    expect(skills.selectedClassicPct).toBe(84.67)
    expect(skills.castClassicCount).toBe(107)
    expect(skills.castClassicPct).toBe(71.33)

    expect(skills.selectedByClass).toMatchObject({
      ama: 24,
      sor: 26,
      nec: 27,
      pal: 30,
      bar: 20,
    })
    expect(skills.castByClass).toMatchObject({
      ama: 24,
      sor: 26,
      nec: 27,
      pal: 10,
      bar: 20,
    })

    const selectedSet = new Set(skills.selectedClassicIds)
    const castSet = new Set(skills.castClassicIds)
    for (const skillId of MISSING_20_CLASSIC_ACTIVE_SKILL_IDS) {
      expect(selectedSet.has(skillId), `missing selected skill ${skillId}`).toBe(true)
      expect(castSet.has(skillId), `missing cast skill ${skillId}`).toBe(true)
    }
  }, 180_000)

  it('exercises live missiles, freeze/stun/Holy Shield/Conversion+fpRemove expiry, and dual-hand quantity decrements in real-DLL traces', () => {
    // 1. Amazon Bow: all 13 bow missile classes, freeze state, Immolation skilldelay + ground fire DoTs.
    const amaRows = readTraceRows('k9-ama-bow-skills').filter((r) => (r.frame ?? 0) >= 3)
    const amaMissiles = new Set<number>()
    const amaStates = new Set<number>()
    let amaDots = 0
    let amaDmg = 0
    for (const row of amaRows) {
      for (const [rc] of row.in ?? []) expect(rc).toBe(0)
      for (const m of row.t3 ?? []) amaMissiles.add(m[1]!)
      for (const s of row.st ?? []) for (const sid of s.slice(2)) amaStates.add(sid)
      amaDots += (row.dot ?? []).length
      amaDmg += (row.dmg ?? []).length
    }
    for (const mid of [12, 27, 28, 40, 41, 85, 86, 87, 213, 230, 656, 657, 682]) {
      expect(amaMissiles.has(mid), `Amazon bow trace missing missile class ${mid}`).toBe(true)
    }
    expect(amaStates.has(1)).toBe(true) // Freeze
    expect(amaStates.has(121)).toBe(true) // Immolation Arrow skilldelay
    expect(amaDots).toBeGreaterThan(0)
    expect(amaDmg).toBeGreaterThan(0)

    // 2. Paladin Combat: Holy Shield buff + expiry, Smite stun, Conversion state + full 400f fpRemove expiry, Holy Bolt, Blessed Hammer, FoH.
    const palRows = readTraceRows('k9-pal-combat-skills').filter((r) => (r.frame ?? 0) >= 3)
    const palMissiles = new Set<number>()
    const holyShieldFrames: number[] = []
    const stunFrames: number[] = []
    const conversionFrames: number[] = []
    const delayFrames: number[] = []
    let palLastFrame = 0
    for (const row of palRows) {
      const f = row.frame ?? 0
      palLastFrame = Math.max(palLastFrame, f)
      for (const [rc] of row.in ?? []) expect(rc).toBe(0)
      for (const m of row.t3 ?? []) palMissiles.add(m[1]!)
      for (const s of row.st ?? []) {
        const sids = s.slice(2)
        if (sids.includes(101)) holyShieldFrames.push(f)
        if (sids.includes(21)) stunFrames.push(f)
        if (sids.includes(53)) conversionFrames.push(f)
        if (sids.includes(121)) delayFrames.push(f)
      }
    }
    expect(palMissiles.has(55)).toBe(true) // holybolt
    expect(palMissiles.has(92)).toBe(true) // blessedhammer
    expect(palMissiles.has(233)).toBe(true) // fistoftheheavensdelay
    expect(holyShieldFrames.length).toBeGreaterThan(100)
    expect(holyShieldFrames[holyShieldFrames.length - 1]!).toBeLessThan(palLastFrame)
    expect(stunFrames.length).toBeGreaterThan(0)
    expect(conversionFrames.length).toBe(400) // Exact 16s Conversion duration
    expect(conversionFrames[conversionFrames.length - 1]!).toBeLessThan(palLastFrame) // Expired cleanly via 0x6FCB14F0 fpRemove
    expect(delayFrames.length).toBeGreaterThan(0)

    // 3. Barbarian Double Throw: throwing knife missiles (36), dual-hand quantity decrements in bodyLoc 4 & 5, monster damage.
    const barRows = readTraceRows('k9-bar-double-throw').filter((r) => (r.frame ?? 0) >= 3)
    const barMissiles = new Set<number>()
    let barDmg = 0
    for (const row of barRows) {
      for (const [rc] of row.in ?? []) expect(rc).toBe(0)
      for (const m of row.t3 ?? []) barMissiles.add(m[1]!)
      barDmg += (row.dmg ?? []).length
    }
    expect(barMissiles.has(36)).toBe(true) // throwknife
    expect(barDmg).toBeGreaterThan(0)

    const readTkfQty = (row: TraceRowLite, bodyLoc: number): number => {
      const it = (row.t4 ?? []).find((r) => r[1] === 43 && r[2] === 1 && r[3] === bodyLoc)
      expect(it, `missing tkf at bodyLoc ${bodyLoc}`).toBeDefined()
      for (let i = 30; i + 2 < it!.length; i += 3) {
        if (it![i] === 70) return it![i + 2]!
      }
      throw new Error(`stat 70 (quantity) not found on tkf at bodyLoc ${bodyLoc}`)
    }
    const barFirst = barRows[0]!
    const barLast = barRows[barRows.length - 1]!
    expect(readTkfQty(barLast, 4)).toBeLessThan(readTkfQty(barFirst, 4))
    expect(readTkfQty(barLast, 5)).toBeLessThan(readTkfQty(barFirst, 5))
  })
})
