#!/usr/bin/env npx tsx
/**
 * Refresh the recorded S2C stream (`.d2cap`) of stand-alone play-recording pairs, i.e.
 * `<name>.d2play.json` + `<name>.dll-trace.ndjson.gz` that live outside a `manifest.json`
 * directory (`tests/fixtures/oracle/play/play-town-walk.*`, `tests/fixtures/oracle/play/probes/*`).
 * Manifest directories are handled by `rerecord-play-recordings.ts`.
 *
 * The real-DLL trace depends only on the save and the inputs and is never touched. The tool
 * replays the bundle's inputs on today's kernel, and rewrites the bundle's `.d2cap` only when the
 * replayed stream is in full real-DLL lockstep: no F3+ packet divergence, no unit-state
 * divergence and no strict lockstep violation (Frame-2 join burst, join sync group, logon pong,
 * Queue-0 input log). A stand-alone pair has no manifest ratchet, so anything less is an error.
 *
 * Usage:
 *   npx tsx tools/oracle/refresh-play-bundle.ts [--check] [--tiles <dir>] <bundle.d2play.json> ...
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { parsePlayRecordingBundle113c, replayPlayRecording113c } from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import {
  compareMultiClientOracleWithRecording,
  isMultiClientBundle,
  oracleQueue0InputsForMultiClient,
  replayMultiClientPlayRecording113c,
} from './multi-client-replay.ts'
import { writeFileAtomic } from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const LOG = '[refresh-play-bundle]'

type AreaBootstrapResolver = ReturnType<typeof createAreaBootstrapResolver>

export interface RefreshPlayBundleOptions {
  readonly bundlePath: string
  /** Report only; never write. */
  readonly check?: boolean | undefined
  readonly resolveAreaBootstrap: AreaBootstrapResolver
}

export interface RefreshPlayBundleResult {
  readonly name: string
  /** `true` iff today's kernel produces a different `.d2cap` than the bundle holds. */
  readonly changed: boolean
  readonly framesCompared: number
  readonly matchingFrames: number
}

/** Refresh one stand-alone pair; throws unless the replayed stream is in full real-DLL lockstep. */
export function refreshPlayBundle(options: RefreshPlayBundleOptions): RefreshPlayBundleResult {
  const bundlePath = resolve(options.bundlePath)
  if (!bundlePath.endsWith('.d2play.json')) {
    throw new Error(`${bundlePath}: expected a <name>.d2play.json bundle`)
  }
  const tracePath = `${bundlePath.slice(0, -'.d2play.json'.length)}.dll-trace.ndjson.gz`
  if (!existsSync(tracePath)) {
    throw new Error(`${bundlePath}: no sibling real-DLL trace ${tracePath}`)
  }
  const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
  const oracleText = gunzipSync(readFileSync(tracePath)).toString('utf8')
  const probe = createUnitStateProbe(oracleText)
  const isMc = isMultiClientBundle(bundle)
  const res = isMc
    ? replayMultiClientPlayRecording113c(bundle, {
        resolveAreaBootstrap: options.resolveAreaBootstrap,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: probe.onFrame,
        onAfterReplay: probe.onAfterReplay,
      })
    : replayPlayRecording113c(bundle, {
        resolveAreaBootstrap: options.resolveAreaBootstrap,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: probe.onFrame,
        onAfterReplay: probe.onAfterReplay,
      })
  const stateDiv = probe.finish()
  if (
    res.firstMismatch !== null &&
    res.firstMismatch.kind !== 's2c-record' &&
    res.firstMismatch.kind !== 's2c-count'
  ) {
    throw new Error(`${bundle.name}: inputs did not replay: ${JSON.stringify(res.firstMismatch)}`)
  }
  const cmp = isMc
    ? compareMultiClientOracleWithRecording(oracleText, res.replayed, bundle.scenario, {
        expectedQueue0: oracleQueue0InputsForMultiClient(bundle.scenario),
      })
    : compareOracleWithRecording(oracleText, res.replayed.d2cap, bundle.scenario.frames, {
        expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
      })
  if (cmp.firstDivergence !== null) {
    const d = cmp.firstDivergence
    throw new Error(
      `${bundle.name}: real DLL lockstep diverged at F${d.frame}:\n  DLL:       ${d.oracle.join(' | ') || '<none>'}\n  recording: ${d.recording.join(' | ') || '<none>'}`,
    )
  }
  if (stateDiv !== null) {
    throw new Error(
      `${bundle.name}: unit state diverged at F${stateDiv.frame} (${stateDiv.kind}${stateDiv.field !== undefined ? `:${stateDiv.field}` : ''})`,
    )
  }
  const violations = strictLockstepViolations(cmp)
  if (violations.length > 0) {
    throw new Error(`${bundle.name}: real DLL lockstep rejected:\n  ${violations.join('\n  ')}`)
  }
  const changed = res.firstMismatch !== null
  if (changed && options.check !== true) {
    writeFileAtomic(
      bundlePath,
      JSON.stringify({
        ...bundle,
        d2cap: res.replayed.d2cap,
        ...(isMc && res.replayed.d2capByClient !== undefined
          ? { d2capByClient: res.replayed.d2capByClient }
          : {}),
      }),
    )
  }
  return {
    name: bundle.name,
    changed,
    framesCompared: cmp.framesCompared,
    matchingFrames: cmp.matchingFrames,
  }
}

async function main(argv: readonly string[]): Promise<void> {
  let check = false
  let tilesDir = join(REPO_ROOT, 'public/act-packs/tiles')
  const bundles: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--check') check = true
    else if (arg === '--tiles') {
      const v = argv[++i]
      if (v === undefined) throw new Error('--tiles requires a value')
      tilesDir = resolve(v)
    } else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`)
    else bundles.push(arg)
  }
  if (bundles.length === 0) {
    throw new Error(
      'Usage: refresh-play-bundle.ts [--check] [--tiles <dir>] <bundle.d2play.json> ...',
    )
  }
  const mapService = await loadMapServiceFromDir(tilesDir)
  if (mapService.getDrlgBundleData() === null) {
    throw new Error(`Packed tiles at ${tilesDir} carry no DRLG bundle`)
  }
  const resolveAreaBootstrap = createAreaBootstrapResolver(
    createMapServiceAreaLevelSource(mapService),
  )
  for (const bundlePath of bundles) {
    const r = refreshPlayBundle({ bundlePath, check, resolveAreaBootstrap })
    console.log(
      `${LOG} ${r.name}: DLL-identical ${r.matchingFrames}/${r.framesCompared}, stream ${r.changed ? (check ? 'CHANGED (not written)' : 'CHANGED, bundle rewritten') : 'unchanged'}`,
    )
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    () => process.exit(0),
    (err) => {
      console.error(`${LOG} FAIL:`, err instanceof Error ? err.message : err)
      process.exit(1)
    },
  )
}
