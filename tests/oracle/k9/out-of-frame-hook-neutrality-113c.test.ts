/**
 * `#2098` (`[K9-4]`) Gate 2 challenger regression: the out-of-frame capture hooks must not perturb
 * the real DLL or the pre-existing K1-K6 trace contract.
 *
 * Reference-differential evidence behind this test (53 committed `*.oracle.ndjson.gz` scenarios,
 * 61,690 frames, `d2oracle.dll` + `d2host-113c.exe` built once from the pre-`#2098` sources and once
 * from the `#2098` sources): outside the added `s2cOutOfFrame` / `s2cPre` / `s2cPost` keys every
 * unit, item, state, RNG, `gs`, `dmg`, `dot` and `in` value is byte-identical, and the in-frame
 * `s2c` stream has the same packets in the same order. The only byte differences (160 packets in
 * 13 scenarios) sit in disassembly-proven uninitialized padding (stack residue), which moves with
 * the hook's own stack usage.
 *
 * `k6-town-npc-gamble-waypoint` is one of those 13 scenarios, so unlike the three scenarios pinned
 * by `tests/oracle/headless-host.test.ts` it exercises the residue-sensitive packets.
 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { isOracleToolchainAvailable113c } from '../../../tools/oracle/fn-daemon.ts'
import { normalizeS2cPacket113c } from '../../../tools/oracle/lib/s2c-normalizer.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const RUN_HEADLESS = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const SCENARIO = join(REPO_ROOT, 'tools/oracle/k6/scenarios/k6-town-npc-gamble-waypoint.json')
const GOLDEN = join(
  REPO_ROOT,
  'tests/fixtures/oracle/k6/k6-town-npc-gamble-waypoint.oracle.ndjson.gz',
)

/** Keys `#2098` may add; everything else is the pre-existing K1-K6 contract. */
const OUT_OF_FRAME_HEADER_KEY = 's2cOutOfFrame'
const OUT_OF_FRAME_ROW_KEYS: readonly string[] = ['s2cPre', 's2cPost']
/** Opcodes that carry disassembly-proven uninitialized padding (`tools/oracle/lib/s2c-normalizer.ts`). */
const PADDED_OPCODES: readonly string[] = ['16', '21', '22', '26', '27', '2a', '50', '58', '62', '82']

describe('[#2098 challenger] out-of-frame hooks are neutral for K1-K6 golden scenarios', () => {
  it('requires the rootless Wine + headless oracle toolchain (never silently skips)', () => {
    expect(isOracleToolchainAvailable113c()).toBe(true)
  })

  it('k6-town-npc-gamble-waypoint: a live real-DLL run equals the committed golden outside the out-of-frame keys and proven padding bytes', () => {
    expect(isOracleToolchainAvailable113c()).toBe(true)
    const workDir = mkdtempSync(join(tmpdir(), 'k9-oof-neutral-'))
    try {
      const outTrace = join(workDir, 'live.ndjson')
      execFileSync('bash', [RUN_HEADLESS, SCENARIO, outTrace], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 120_000,
      })
      const live = readFileSync(outTrace, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
      const golden = gunzipSync(readFileSync(GOLDEN))
        .toString('utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
      expect(live.length).toBe(golden.length)
      expect(golden.length).toBe(276)

      // Header: identical once the opt-in marker (if any) is removed.
      const liveHeader = Object.entries(JSON.parse(live[0]!) as Record<string, unknown>).filter(
        ([key]) => key !== OUT_OF_FRAME_HEADER_KEY,
      )
      expect(JSON.stringify(liveHeader)).toBe(
        JSON.stringify(Object.entries(JSON.parse(golden[0]!) as Record<string, unknown>)),
      )

      let rawS2cDifferences = 0
      for (let i = 1; i < golden.length; i++) {
        const goldenRow = Object.entries(JSON.parse(golden[i]!) as Record<string, unknown>)
        const liveRow = Object.entries(JSON.parse(live[i]!) as Record<string, unknown>).filter(
          ([key]) => !OUT_OF_FRAME_ROW_KEYS.includes(key),
        )
        // Same keys in the same order.
        expect(
          liveRow.map(([key]) => key),
          `line ${i}: keys`,
        ).toEqual(goldenRow.map(([key]) => key))
        for (let k = 0; k < goldenRow.length; k++) {
          const [key, goldenValue] = goldenRow[k]!
          const liveValue = liveRow[k]![1]
          if (key !== 's2c') {
            // Units, items, states, RNG, gs, dmg, dot, in, frame: byte-identical.
            expect(JSON.stringify(liveValue), `line ${i}: ${key}`).toBe(JSON.stringify(goldenValue))
            continue
          }
          const goldenS2c = goldenValue as string[]
          const liveS2c = liveValue as string[]
          expect(liveS2c.length, `line ${i}: in-frame s2c packet count`).toBe(goldenS2c.length)
          for (let p = 0; p < goldenS2c.length; p++) {
            if (liveS2c[p] === goldenS2c[p]) continue
            rawS2cDifferences++
            const opcode = goldenS2c[p]!.slice(0, 2).toLowerCase()
            expect(PADDED_OPCODES, `line ${i} packet ${p}: raw difference in 0x${opcode}`).toContain(
              opcode,
            )
            expect(liveS2c[p]!.length, `line ${i} packet ${p}: length`).toBe(goldenS2c[p]!.length)
            expect(
              normalizeS2cPacket113c(liveS2c[p]!),
              `line ${i} packet ${p}: difference outside proven padding`,
            ).toBe(normalizeS2cPacket113c(goldenS2c[p]!))
          }
        }
      }
      // Stack-residue churn observed on this scenario: 0 packets with the pre-#2098 hook, 32
      // (`0x22` x31, `0x2A` x1) with the `#2098` hook; it can never exceed the padded packets.
      const paddedPackets = golden
        .slice(1)
        .flatMap((l) => (JSON.parse(l) as { s2c: string[] }).s2c)
        .filter((hex) => PADDED_OPCODES.includes(hex.slice(0, 2).toLowerCase())).length
      expect(paddedPackets).toBeGreaterThan(0)
      expect(rawS2cDifferences).toBeLessThanOrEqual(paddedPackets)
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  }, 180_000)
})
