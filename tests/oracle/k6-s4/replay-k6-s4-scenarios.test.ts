/**
 * [K9-14 / #2108] Full-Horizon TS Lockstep Replay Gate for all 8 `k6-s4` Scenarios (5,107 frames):
 * - Reuses `tools/oracle/k6/k6-replay.ts` directly (`runK6SuiteReplay113c('k6-s4', ...)`).
 * - Boots `tests/fixtures/oracle/k6-s4/<name>.snap-f002.ndjson.gz` through pure `ReplayKernel113c`
 *   and replays strictly against the real 1.13c DLL goldens (`<name>.oracle.ndjson.gz`).
 * - Enforces full strict & position horizons (`horizons.json`), `otherThreadHits === 0`, manifest
 *   validity, exact per-scenario `D2Common`/`D2Game` INT3 hits, zero unexempted F3+ runtime exec
 *   gaps (`computeK6SteppedRuntimeExecSummary113c`), 1-bit `seedLo` tamper negative control, and
 *   genuine multi-act crawl, Barbarian corpse/Find Item/Grim Ward, Life Tap/proc, Hell Set-item
 *   death/corpse, and Act 1-5 DRLG gameplay invariants.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { D2UnitStrc } from '../../../src/server/mem/layout.generated.ts'
import {
  K6_S4_REPLAY_SCENARIOS_113C,
  k6SuiteSnapshotPath113c,
  loadK6SuiteCoverage113c,
  loadK6SuiteGolden113c,
  loadK6SuiteHorizons113c,
  loadK6SuiteScenario113c,
  runK6SuiteReplay113c,
  type K6S4ReplayScenarioName113c,
} from '../../../tools/oracle/k6/k6-replay.ts'
import { computeK6SteppedRuntimeExecSummary113c } from '../../../tools/oracle/k6/k6-runtime-exec-exemptions.ts'
import {
  REPO_ROOT_113C,
  bootFromSnapshot113c,
  diffFrame113c,
  loadManifest113c,
  loadSnapshotFile113c,
  manifestKey113c,
  sampleFrame113c,
  type ReplayResult113c,
} from '../../../tools/oracle/kern-replay/replay-113c.ts'

interface K6S4ScenarioSpec113c {
  readonly name: K6S4ReplayScenarioName113c
  readonly frames: number
  readonly totalHits: number
  readonly d2CommonExecuted: number
  readonly d2GameExecuted: number
  readonly minStrictHorizon: number
  readonly minPosHorizon: number
}

const K6_S4_SCENARIO_SPECS_113C: readonly K6S4ScenarioSpec113c[] = [
  {
    name: 'k6s4-act1-forgotten-tower-crawl',
    frames: 1040,
    totalHits: 1342,
    d2CommonExecuted: 754,
    d2GameExecuted: 588,
    minStrictHorizon: 1040,
    minPosHorizon: 1040,
  },
  {
    name: 'k6s4-act3-ruined-temple-crawl',
    frames: 556,
    totalHits: 1253,
    d2CommonExecuted: 693,
    d2GameExecuted: 560,
    minStrictHorizon: 556,
    minPosHorizon: 556,
  },
  {
    name: 'k6s4-act5-frigid-highlands-combat',
    frames: 463,
    totalHits: 1134,
    d2CommonExecuted: 628,
    d2GameExecuted: 506,
    minStrictHorizon: 463,
    minPosHorizon: 463,
  },
  {
    name: 'k6s4-barb-corpses-throw-procs',
    frames: 550,
    totalHits: 1294,
    d2CommonExecuted: 733,
    d2GameExecuted: 561,
    minStrictHorizon: 550,
    minPosHorizon: 550,
  },
  {
    name: 'k6s4-combat-procs-necro-events',
    frames: 860,
    totalHits: 1345,
    d2CommonExecuted: 729,
    d2GameExecuted: 616,
    minStrictHorizon: 860,
    minPosHorizon: 860,
  },
  {
    name: 'k6s4-death-corpse-c2s-tomes-craft',
    frames: 710,
    totalHits: 1446,
    d2CommonExecuted: 807,
    d2GameExecuted: 639,
    minStrictHorizon: 710,
    minPosHorizon: 710,
  },
  {
    name: 'k6s4-world-act12-drlg-eclipse',
    frames: 447,
    totalHits: 1047,
    d2CommonExecuted: 614,
    d2GameExecuted: 433,
    minStrictHorizon: 447,
    minPosHorizon: 447,
  },
  {
    name: 'k6s4-world-act35-drlg-quests',
    frames: 481,
    totalHits: 1191,
    d2CommonExecuted: 684,
    d2GameExecuted: 507,
    minStrictHorizon: 481,
    minPosHorizon: 481,
  },
]

function collectCoverageFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectCoverageFiles(full, out)
    else if (entry.name.endsWith('.coverage.ndjson.gz')) out.push(full)
  }
  return out
}

function loadCoverageKeysFromFiles(files: readonly string[]): { d2Common: Set<string>; d2Game: Set<string> } {
  const d2Common = new Set<string>()
  const d2Game = new Set<string>()
  for (const file of files) {
    const lines = gunzipSync(readFileSync(file))
      .toString('utf8')
      .split('\n')
      .filter((l) => l.trim().length > 0)
    for (let i = 1; i < lines.length; i++) {
      const o = JSON.parse(lines[i]!) as { m: string; va: string }
      const key = manifestKey113c(o.m, parseInt(o.va, 16))
      if (o.m === 'D2Common') d2Common.add(key)
      else if (o.m === 'D2Game') d2Game.add(key)
    }
  }
  return { d2Common, d2Game }
}

function summarizeGolden(name: K6S4ReplayScenarioName113c): {
  readonly areas: Set<number>
  readonly modes: Set<number>
  readonly opcodes: Map<string, number>
  readonly monsterIds: Set<number>
  readonly monsterClasses: Set<number>
  readonly missileIds: Set<number>
  readonly itemIds: Set<number>
  readonly hasCorpse: boolean
} {
  const trace = loadK6SuiteGolden113c('k6-s4', name)
  const areas = new Set<number>()
  const modes = new Set<number>()
  const opcodes = new Map<string, number>()
  const monsterIds = new Set<number>()
  const monsterClasses = new Set<number>()
  const missileIds = new Set<number>()
  const itemIds = new Set<number>()
  let hasCorpse = false
  for (const fr of trace.frames.values()) {
    for (const p of fr.t0 ?? []) {
      if (p[0] === 1) {
        modes.add(p[2] as number)
        areas.add(p[7] as number)
      } else {
        hasCorpse = true
      }
    }
    for (const m of fr.t1 ?? []) {
      monsterIds.add(m[0] as number)
      monsterClasses.add(m[1] as number)
    }
    for (const ms of fr.t3 ?? []) missileIds.add(ms[0] as number)
    for (const it of fr.t4 ?? []) itemIds.add(it[0] as number)
    for (const pkt of fr.s2c ?? []) {
      const op = pkt.slice(0, 2).toLowerCase()
      opcodes.set(op, (opcodes.get(op) ?? 0) + 1)
    }
  }
  return { areas, modes, opcodes, monsterIds, monsterClasses, missileIds, itemIds, hasCorpse }
}

const horizonsByScenario = loadK6SuiteHorizons113c('k6-s4')
const cachedReplay = new Map<K6S4ReplayScenarioName113c, ReplayResult113c>()

function getReplay(name: K6S4ReplayScenarioName113c): ReplayResult113c {
  let r = cachedReplay.get(name)
  if (r === undefined) {
    r = runK6SuiteReplay113c('k6-s4', name, 2)
    cachedReplay.set(name, r)
  }
  return r
}

describe('[K9-14 / #2108] k6-s4 8-scenario full-horizon F2 replay and real-DLL INT3 coverage gate', () => {
  it('registers all 8 k6-s4 scenarios in tests/fixtures/oracle/k6-s4/horizons.json at full horizon (5,107 frames)', () => {
    expect(Object.keys(horizonsByScenario).sort()).toEqual([...K6_S4_REPLAY_SCENARIOS_113C].sort())
    let totalFrames = 0
    for (const spec of K6_S4_SCENARIO_SPECS_113C) {
      totalFrames += spec.frames
      expect(horizonsByScenario[spec.name]).toEqual({
        bootFrame: 2,
        strict: spec.frames,
        pos: spec.frames,
      })
    }
    expect(totalFrames).toBe(5107)
  })

  for (const spec of K6_S4_SCENARIO_SPECS_113C) {
    it(`${spec.name}: boots F2, achieves full zero-divergence horizon (${spec.frames}/${spec.frames}), verifies INT3 coverage (${spec.totalHits} hits), and has 0 F3+ runtime exec gap`, () => {
      const h = horizonsByScenario[spec.name]!
      const r = getReplay(spec.name)
      expect(r.bootCheck).toBeNull()
      expect(r.lastGoldenFrame).toBe(spec.frames)
      expect(r.firstStrictDivergence).toBeNull()
      expect(r.firstPosDivergence).toBeNull()
      expect(r.strictHorizon).toBeGreaterThanOrEqual(h.strict)
      expect(r.posHorizon).toBeGreaterThanOrEqual(h.pos)
      expect(r.strictHorizon).toBe(spec.minStrictHorizon)
      expect(r.posHorizon).toBe(spec.minPosHorizon)

      const cov = loadK6SuiteCoverage113c('k6-s4', spec.name)
      expect(cov.from).toBe(1)
      expect(cov.to).toBe(spec.frames)
      expect(cov.entries).toBe(4810)
      expect(cov.otherThreadHits).toBe(0)
      expect(cov.hit).toBe(spec.totalHits)

      const manifest = loadManifest113c()
      let cCount = 0
      let gCount = 0
      for (const hit of cov.hits) {
        const key = manifestKey113c(hit.module, hit.va)
        expect(manifest.has(key), `${spec.name}: ${key} missing from manifest-113c.json`).toBe(true)
        if (hit.module === 'D2Common') cCount++
        else if (hit.module === 'D2Game') gCount++
      }
      expect(cCount).toBe(spec.d2CommonExecuted)
      expect(gCount).toBe(spec.d2GameExecuted)

      const stepped = computeK6SteppedRuntimeExecSummary113c(spec.name, cov, r.tsExecutedVas, 2)
      expect(
        stepped.d2CommonUnexemptedGap,
        `${spec.name}: unexempted F3+ D2Common runtime gap: ${stepped.missingSteppedD2CommonVas.join(', ')}`,
      ).toBe(0)
      expect(
        stepped.d2GameUnexemptedGap,
        `${spec.name}: unexempted F3+ D2Game runtime gap: ${stepped.missingSteppedD2GameVas.join(', ')}`,
      ).toBe(0)
    })
  }

  it('negative control: diffFrame113c catches 1-bit player seedLo tamper on k6s4-death-corpse-c2s-tomes-craft F2 snapshot', () => {
    const name: K6S4ReplayScenarioName113c = 'k6s4-death-corpse-c2s-tomes-craft'
    const golden = loadK6SuiteGolden113c('k6-s4', name)
    const scenario = loadK6SuiteScenario113c('k6-s4', name)
    const saveBytes = new Uint8Array(readFileSync(join(REPO_ROOT_113C, scenario.save!)))
    const snap = loadSnapshotFile113c(k6SuiteSnapshotPath113c('k6-s4', name, 2))
    const world = bootFromSnapshot113c(snap, saveBytes)
    const f2Gold = golden.frames.get(2)!

    expect(diffFrame113c(f2Gold, sampleFrame113c(world, golden.header), golden.header, 'strict')).toBeNull()

    const pPlayer = world.m.u32((world.pGame + 0x1120 + 1 * 4) >>> 0)
    expect(pPlayer).not.toBe(0)
    const origSeed = world.m.get(pPlayer, D2UnitStrc.seedLo)
    world.m.set(pPlayer, D2UnitStrc.seedLo, (origSeed ^ 1) >>> 0)
    const dSeed = diffFrame113c(f2Gold, sampleFrame113c(world, golden.header), golden.header, 'strict')
    expect(dSeed).not.toBeNull()
    expect(dSeed!.field).toBe('seedLo')
    world.m.set(pPlayer, D2UnitStrc.seedLo, origSeed)
  })

  it('verifies k6-s4 real-DLL INT3 union (+18 D2Common, +68 D2Game net-new over k1..k6-s3) and genuine gameplay invariants across all 8 scenarios', () => {
    const fxRoot = join(REPO_ROOT_113C, 'tests/fixtures/oracle')
    const baseFiles = ['k1', 'k3', 'k4', 'k6', 'k6-s2', 'k6-s3'].flatMap((s) =>
      collectCoverageFiles(join(fxRoot, s)),
    )
    const baseCov = loadCoverageKeysFromFiles(baseFiles)
    const s4Cov = loadCoverageKeysFromFiles(collectCoverageFiles(join(fxRoot, 'k6-s4')))

    let netNewC = 0
    for (const k of s4Cov.d2Common) if (!baseCov.d2Common.has(k)) netNewC++
    let netNewG = 0
    for (const k of s4Cov.d2Game) if (!baseCov.d2Game.has(k)) netNewG++
    expect(s4Cov.d2Common.size).toBe(1123)
    expect(s4Cov.d2Game.size).toBe(1004)
    expect(netNewC).toBe(18)
    expect(netNewG).toBe(68)

    // 1. Forgotten Tower 5-floor crawl (areas 20..25)
    const tower = summarizeGolden('k6s4-act1-forgotten-tower-crawl')
    for (const a of [1, 6, 20, 21, 22, 23, 24, 25]) expect(tower.areas.has(a)).toBe(true)
    expect(tower.missileIds.size).toBeGreaterThanOrEqual(500)

    // 2. Act 3 Ruined Temple crawl (Kurast Bazaar 80 -> Ruined Temple 94)
    const temple = summarizeGolden('k6s4-act3-ruined-temple-crawl')
    for (const a of [1, 80, 94]) expect(temple.areas.has(a)).toBe(true)
    expect(temple.missileIds.size).toBeGreaterThanOrEqual(400)

    // 3. Act 5 Frigid Highlands high-density missile combat
    const frigid = summarizeGolden('k6s4-act5-frigid-highlands-combat')
    expect(frigid.areas.has(111)).toBe(true)
    expect(frigid.missileIds.size).toBeGreaterThanOrEqual(1000)

    // 4. Barbarian corpses (Find Item drop #17 + Grim Ward periodic missile 0x6FC60E10 + throw)
    const barb = summarizeGolden('k6s4-barb-corpses-throw-procs')
    expect(barb.itemIds.has(17)).toBe(true)
    expect(barb.modes.has(11)).toBe(true)
    expect(barb.missileIds.size).toBeGreaterThanOrEqual(5)

    // 5. Nightmare combat procs + Necromancer events (Blood Golem 290 + Life Tap S2C 0x11 overlays)
    const procs = summarizeGolden('k6s4-combat-procs-necro-events')
    expect(procs.monsterClasses.has(290)).toBe(true)
    expect(procs.opcodes.get('11')).toBeGreaterThanOrEqual(20)

    // 6. Hell death, corpse creation (S2C 0x8E), Set-item unequip/clone (Arctic Furs #16 -> #22), tome stacking (0x22)
    const death = summarizeGolden('k6s4-death-corpse-c2s-tomes-craft')
    expect(death.hasCorpse).toBe(true)
    expect(death.modes.has(0) && death.modes.has(17)).toBe(true)
    expect(death.opcodes.get('8e')).toBe(1)
    expect(death.opcodes.get('22')).toBeGreaterThanOrEqual(4)
    expect(death.itemIds.has(22)).toBe(true)

    // 7. Act 1-2 DRLG & Tainted Sun eclipse across 12 areas
    const w12 = summarizeGolden('k6s4-world-act12-drlg-eclipse')
    expect(w12.areas.size).toBeGreaterThanOrEqual(12)
    expect(w12.monsterIds.size).toBeGreaterThanOrEqual(150)

    // 8. Act 3-5 DRLG & quests across 13 areas
    const w35 = summarizeGolden('k6s4-world-act35-drlg-quests')
    expect(w35.areas.size).toBeGreaterThanOrEqual(13)
    expect(w35.opcodes.get('5d')).toBeGreaterThanOrEqual(3)
    expect(w35.opcodes.get('60')).toBeGreaterThanOrEqual(2)
  })
})
