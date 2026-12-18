/**
 * [K9-14 / #2108] Full-Horizon TS Lockstep Replay Gate for all 3 `k6-s2c` Scenarios (1,370 frames):
 * - Reuses `tools/oracle/k6/k6-replay.ts` directly (`runK6SuiteReplay113c('k6-s2c', ...)`).
 * - Boots `tests/fixtures/oracle/k6-s2c/<name>.snap-f002.ndjson.gz` through pure `ReplayKernel113c`
 *   and replays strictly against the real 1.13c DLL goldens (`<name>.oracle.ndjson.gz`).
 * - Enforces full strict & position horizons (`horizons.json`), `otherThreadHits === 0`, manifest
 *   validity, exact per-scenario `D2Common`/`D2Game` INT3 hits, zero unexempted F3+ runtime exec
 *   gaps (`computeK6SteppedRuntimeExecSummary113c`), 1-bit `seedLo` tamper negative control, and
 *   genuine S2C `0x7D`/`0x98`/`0x99`/`0x9A`/`0xA1`/`0xA2` gameplay invariants.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { D2UnitStrc } from '../../../src/server/mem/layout.generated.ts'
import {
  K6_S2C_REPLAY_SCENARIOS_113C,
  k6SuiteSnapshotPath113c,
  loadK6SuiteCoverage113c,
  loadK6SuiteGolden113c,
  loadK6SuiteHorizons113c,
  loadK6SuiteScenario113c,
  runK6SuiteReplay113c,
  type K6S2cReplayScenarioName113c,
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

interface K6S2cScenarioSpec113c {
  readonly name: K6S2cReplayScenarioName113c
  readonly frames: number
  readonly totalHits: number
  readonly d2CommonExecuted: number
  readonly d2GameExecuted: number
  readonly minStrictHorizon: number
  readonly minPosHorizon: number
}

const K6_S2C_SCENARIO_SPECS_113C: readonly K6S2cScenarioSpec113c[] = [
  {
    name: 'k6s2c-act1-repair-merc-intro',
    frames: 660,
    totalHits: 1448,
    d2CommonExecuted: 780,
    d2GameExecuted: 668,
    minStrictHorizon: 660,
    minPosHorizon: 660,
  },
  {
    name: 'k6s2c-act5-evilhut',
    frames: 270,
    totalHits: 999,
    d2CommonExecuted: 529,
    d2GameExecuted: 470,
    minStrictHorizon: 270,
    minPosHorizon: 270,
  },
  {
    name: 'k6s2c-nm-merc-expword',
    frames: 440,
    totalHits: 1145,
    d2CommonExecuted: 635,
    d2GameExecuted: 510,
    minStrictHorizon: 440,
    minPosHorizon: 440,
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

function collectOpcodeCounts(name: K6S2cReplayScenarioName113c): {
  readonly opcodes: Map<string, number>
  readonly areas: Set<number>
  readonly monsterClasses: Set<number>
  readonly s2c9a: string[]
} {
  const trace = loadK6SuiteGolden113c('k6-s2c', name)
  const opcodes = new Map<string, number>()
  const areas = new Set<number>()
  const monsterClasses = new Set<number>()
  const s2c9a: string[] = []
  for (const fr of trace.frames.values()) {
    for (const pkt of fr.s2c ?? []) {
      const op = pkt.slice(0, 2).toLowerCase()
      opcodes.set(op, (opcodes.get(op) ?? 0) + 1)
      if (op === '9a') s2c9a.push(pkt.toLowerCase())
    }
    for (const p of fr.t0 ?? []) {
      if (p[0] === 1) areas.add(p[7] as number)
    }
    for (const m of fr.t1 ?? []) {
      monsterClasses.add(m[1] as number)
    }
  }
  return { opcodes, areas, monsterClasses, s2c9a }
}

const horizonsByScenario = loadK6SuiteHorizons113c('k6-s2c')
const cachedReplay = new Map<K6S2cReplayScenarioName113c, ReplayResult113c>()

function getReplay(name: K6S2cReplayScenarioName113c): ReplayResult113c {
  let r = cachedReplay.get(name)
  if (r === undefined) {
    r = runK6SuiteReplay113c('k6-s2c', name, 2)
    cachedReplay.set(name, r)
  }
  return r
}

describe('[K9-14 / #2108] k6-s2c 3-scenario full-horizon F2 replay and real-DLL INT3 coverage gate', () => {
  it('registers all 3 k6-s2c scenarios in tests/fixtures/oracle/k6-s2c/horizons.json at full horizon', () => {
    expect(Object.keys(horizonsByScenario).sort()).toEqual([...K6_S2C_REPLAY_SCENARIOS_113C].sort())
    for (const spec of K6_S2C_SCENARIO_SPECS_113C) {
      expect(horizonsByScenario[spec.name]).toEqual({
        bootFrame: 2,
        strict: spec.frames,
        pos: spec.frames,
      })
    }
  })

  for (const spec of K6_S2C_SCENARIO_SPECS_113C) {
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

      const cov = loadK6SuiteCoverage113c('k6-s2c', spec.name)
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

  it('negative control: diffFrame113c catches 1-bit player seedLo tamper on k6s2c-act1-repair-merc-intro F2 snapshot', () => {
    const name: K6S2cReplayScenarioName113c = 'k6s2c-act1-repair-merc-intro'
    const golden = loadK6SuiteGolden113c('k6-s2c', name)
    const scenario = loadK6SuiteScenario113c('k6-s2c', name)
    const saveBytes = new Uint8Array(readFileSync(join(REPO_ROOT_113C, scenario.save!)))
    const snap = loadSnapshotFile113c(k6SuiteSnapshotPath113c('k6-s2c', name, 2))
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

  it('verifies k6-s2c real-DLL INT3 union (+2 D2Common, +24 D2Game net-new over k1..k6-s3) and targeted S2C opcode invariants', () => {
    const fxRoot = join(REPO_ROOT_113C, 'tests/fixtures/oracle')
    const baseFiles = ['k1', 'k3', 'k4', 'k6', 'k6-s2', 'k6-s3'].flatMap((s) =>
      collectCoverageFiles(join(fxRoot, s)),
    )
    const baseCov = loadCoverageKeysFromFiles(baseFiles)
    const s2cCov = loadCoverageKeysFromFiles(collectCoverageFiles(join(fxRoot, 'k6-s2c')))

    let netNewC = 0
    for (const k of s2cCov.d2Common) if (!baseCov.d2Common.has(k)) netNewC++
    let netNewG = 0
    for (const k of s2cCov.d2Game) if (!baseCov.d2Game.has(k)) netNewG++
    expect(s2cCov.d2Common.size).toBe(856)
    expect(s2cCov.d2Game.size).toBe(795)
    expect(netNewC).toBe(2)
    expect(netNewG).toBe(24)

    // 1. k6s2c-act1-repair-merc-intro: S2C 0x7D (item state), 0x99 (proc on unit), 0x9A (17B proc at coords), 0xA1 (merc byte exp), Rogue merc 271
    const s1 = collectOpcodeCounts('k6s2c-act1-repair-merc-intro')
    expect(s1.opcodes.get('7d')).toBeGreaterThanOrEqual(1)
    expect(s1.opcodes.get('99')).toBeGreaterThanOrEqual(3)
    expect(s1.opcodes.get('9a')).toBe(1)
    expect(s1.s2c9a[0]!.length).toBe(34) // 17 bytes
    expect(s1.opcodes.get('a1')).toBeGreaterThanOrEqual(1)
    expect(s1.opcodes.get('81')).toBeGreaterThanOrEqual(1)
    expect(s1.monsterClasses.has(271)).toBe(true)
    expect(s1.areas.has(1) && s1.areas.has(2)).toBe(true)

    // 2. k6s2c-act5-evilhut: S2C 0x98 in Frigid Highlands (area 111)
    const s2 = collectOpcodeCounts('k6s2c-act5-evilhut')
    expect(s2.opcodes.get('98')).toBeGreaterThanOrEqual(1)
    expect(s2.areas.has(109) && s2.areas.has(111)).toBe(true)

    // 3. k6s2c-nm-merc-expword: Nightmare S2C 0xA2 (merc word exp) + Rogue merc 271
    const s3 = collectOpcodeCounts('k6s2c-nm-merc-expword')
    expect(s3.opcodes.get('a2')).toBeGreaterThanOrEqual(3)
    expect(s3.opcodes.get('81')).toBeGreaterThanOrEqual(1)
    expect(s3.monsterClasses.has(271)).toBe(true)
    expect(s3.areas.has(1) && s3.areas.has(2)).toBe(true)
  })
})
