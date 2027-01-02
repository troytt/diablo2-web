/**
 * Real OS `node:worker_threads` driver for Layer 3 Live `realm-server` Multiplayer Golden
 * E2E scenarios (`workerMode: 'thread'`).
 *
 * Invoked via `./node_modules/.bin/tsx tests/realm-server/e2e-mp-golden-worker-driver.ts`
 * (optionally with `--scenario <1..5|e2e-1..e2e-5>`) so `new Worker(...)` spawns genuine OS
 * worker threads sharing the 5-Act `SharedArrayBuffer` DRLG bundle.
 */

import { hydrateNodeExternalData } from '../../tools/lib/hydrate-external-data.ts'
import {
  ALL_MP_GOLDEN_SCENARIO_IDS,
  runAllMpGoldenE2eScenarios,
  type MpGoldenScenarioId,
} from './e2e-mp-golden-runner.ts'

hydrateNodeExternalData()

export const MP_GOLDEN_WORKER_RESULT_PREFIX = 'MP_GOLDEN_WORKER_RESULT:'

function parseScenarioFlag(argv: readonly string[]): MpGoldenScenarioId | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    let raw: string | undefined
    if (arg === '--scenario') {
      raw = argv[i + 1]
      i++
    } else if (arg.startsWith('--scenario=')) {
      raw = arg.slice('--scenario='.length)
    }
    if (raw !== undefined) {
      const normalized = raw.trim().toLowerCase()
      if (/^[1-5]$/.test(normalized)) {
        return `e2e-${normalized}` as MpGoldenScenarioId
      }
      if ((ALL_MP_GOLDEN_SCENARIO_IDS as readonly string[]).includes(normalized)) {
        return normalized as MpGoldenScenarioId
      }
      throw new RangeError(
        `Invalid --scenario value "${raw}" (expected 1..5 or e2e-1..e2e-5)`,
      )
    }
  }
  return undefined
}

async function main(): Promise<void> {
  const onlyScenario = parseScenarioFlag(process.argv.slice(2))
  const result = await runAllMpGoldenE2eScenarios('thread', onlyScenario)
  process.stdout.write(`${MP_GOLDEN_WORKER_RESULT_PREFIX}${JSON.stringify(result)}\n`)
}

void main().catch((err: unknown) => {
  process.stderr.write(
    `e2e-mp-golden-worker-driver error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  )
  process.exit(1)
})
