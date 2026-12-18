#!/usr/bin/env npx tsx
/**
 * `#2098` (`[K9-4]`) — real-DLL probe fixtures for the two out-of-frame S2C paths that no ordinary
 * play recording exercises (`tests/fixtures/oracle/play/probes/`):
 *
 * 1. `q0-ping-town-walk` (`.d2play.json` + `.dll-trace.ndjson.gz`): the committed `play-town-walk`
 *    inputs driven on the live TS kernel with three in-game `C2S 0x6D` Pings (Queue 0) added. The
 *    recorder keeps them as `queue: 0` inputs, `buildOracleScenarioJson` turns them into
 *    `oracleQueue0`, and the real DLL answers each in `D2Game.#10040` with a 33-byte `S2C 0x8F`
 *    in `s2cPre` of the next frame. Imported through `importPlayRecording` (`oracle: true`), so the
 *    pair only lands when TS and the DLL agree packet for packet.
 * 2. `playerpos-town-walk` (`.dll-trace.ndjson.gz` only): the `play-town-walk` scenario with
 *    `oraclePlayerPosRegistry: true`, i.e. the `PlayerPos` registry value that enables
 *    `0x6FC4D54F -> 0x6FC4C060 -> 0x6FCAA2A0` (`S2C 0x16`, written straight into the client packet
 *    chunk, bypassing `0x6FCAA3E0`). The TS kernel has no counterpart for this non-default
 *    registry switch, so this is a DLL-only capture: it proves the `0x6FCAA2A0` hook end to end
 *    and documents the packet's real bytes.
 *
 * Usage:
 *   ORACLE_PREFIX='' npx tsx tools/oracle/record-k9-out-of-frame-probes.ts [--only q0|playerpos]
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { hexToBytes } from '../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import { buildOracleScenarioJson, importPlayRecording } from './import-play-recording.ts'
import { writeFileAtomic } from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const PLAY_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')
const LOG = '[record-k9-out-of-frame-probes]'

export const OUT_OF_FRAME_PROBES_DIR = join(PLAY_ROOT, 'probes')
export const Q0_PING_PROBE_NAME = 'q0-ping-town-walk'
export const PLAYERPOS_PROBE_NAME = 'playerpos-town-walk'

/**
 * `(kernel frame, C2S 0x6D bytes)` of the probe pings: the ping is fed once the kernel has
 * completed that frame, so the DLL host dispatches it in the `RecvPackets` ahead of the next one.
 * Frame 11 is followed by an idle frame, frame 67 by a frame that carries in-frame and post-frame
 * packets, frame 139 sits in a long idle stretch (the pong is then the only pending client data
 * when the post-frame cadence `0x6FC4BE20` checks `pClient+0x1B8`). The second ping has a non-zero
 * payload: `0x6FC6A780` answers with the same all-zero 33-byte pong regardless.
 */
export const Q0_PING_PROBE_INPUTS: readonly (readonly [number, string])[] = [
  [11, `6d${'00'.repeat(12)}`],
  [67, '6d78563412efcdab0000000000'],
  [139, `6d${'00'.repeat(12)}`],
]

function loadTownWalkBundle(): PlayRecordingBundle113c {
  return parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(join(PLAY_ROOT, 'play-town-walk.d2play.json'), 'utf8')),
  )
}

/** Drive the committed `play-town-walk` inputs plus the probe pings on the live TS kernel. */
export async function recordQ0PingTownWalkBundle(): Promise<PlayRecordingBundle113c> {
  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(
    createMapServiceAreaLevelSource(mapService),
  )
  const base = loadTownWalkBundle()
  const sc = base.scenario
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: sc.charName,
    d2s: playRecordingBase64ToBytes(base.d2sBase64),
    difficulty: sc.difficulty,
    mapSeed: sc.seed,
    playersX: sc.playersX,
    resolveAreaBootstrap,
    playRecorder: new PlayRecorder113c(),
  })
  const clientId = adapter.handle.clientId
  let cursor = 0
  const feedDue = (): void => {
    const frame = adapter.bridge.frame
    while (cursor < sc.inputs.length && sc.inputs[cursor]!.frame <= frame) {
      const input = sc.inputs[cursor]!
      if (input.frame !== frame || input.paused === true) {
        throw new Error(`play-town-walk input[${cursor}] cannot be replayed at kernel frame ${frame}`)
      }
      if (!adapter.bridge.feedC2SPacket(clientId, hexToBytes(input.c2s))) {
        throw new Error(`play-town-walk input[${cursor}] was rejected`)
      }
      cursor++
    }
    for (const [pingFrame, pingHex] of Q0_PING_PROBE_INPUTS) {
      if (pingFrame === frame && !adapter.bridge.feedC2SPacket(clientId, hexToBytes(pingHex))) {
        throw new Error(`probe ping at kernel frame ${frame} was rejected`)
      }
    }
  }
  while (adapter.bridge.frame < sc.frames) {
    feedDue()
    adapter.bridge.stepFrame()
  }
  feedDue()
  return exportPlayRecording113c(adapter, {
    name: Q0_PING_PROBE_NAME,
    description:
      'play-town-walk inputs plus three in-game C2S 0x6D Pings (Queue 0): real-DLL S2C 0x8F probe',
  })
}

async function recordQ0PingProbe(): Promise<void> {
  const bundle = await recordQ0PingTownWalkBundle()
  const work = mkdtempSync(join(tmpdir(), 'k9-oof-q0-'))
  try {
    const bundlePath = join(work, `${Q0_PING_PROBE_NAME}.d2play.json`)
    writeFileSync(bundlePath, JSON.stringify(bundle))
    const imported = await importPlayRecording({
      bundlePath,
      outDir: join(work, 'out'),
      tilesDir: TILES_DIR,
      verifyTs: true,
      oracle: true,
    })
    if (imported.oracleTracePath === null) {
      throw new Error('importPlayRecording produced no real-DLL trace')
    }
    mkdirSync(OUT_OF_FRAME_PROBES_DIR, { recursive: true })
    writeFileAtomic(
      join(OUT_OF_FRAME_PROBES_DIR, `${Q0_PING_PROBE_NAME}.d2play.json`),
      JSON.stringify(bundle),
    )
    writeFileAtomic(
      join(OUT_OF_FRAME_PROBES_DIR, `${Q0_PING_PROBE_NAME}.dll-trace.ndjson.gz`),
      readFileSync(imported.oracleTracePath),
    )
    console.log(`${LOG} ${Q0_PING_PROBE_NAME}: ${imported.frames} frames, ${imported.inputs} inputs`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

function recordPlayerPosProbe(): void {
  const base = loadTownWalkBundle()
  const work = mkdtempSync(join(tmpdir(), 'k9-oof-pp-'))
  try {
    const d2sPath = join(work, `${PLAYERPOS_PROBE_NAME}.d2s`)
    writeFileSync(d2sPath, playRecordingBase64ToBytes(base.d2sBase64))
    const scenarioPath = join(work, `${PLAYERPOS_PROBE_NAME}.json`)
    writeFileSync(
      scenarioPath,
      JSON.stringify({
        ...buildOracleScenarioJson(base, PLAYERPOS_PROBE_NAME, d2sPath),
        oraclePlayerPosRegistry: true,
      }),
    )
    const rawTrace = join(work, `${PLAYERPOS_PROBE_NAME}.ndjson`)
    const run = spawnSync(
      join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh'),
      [scenarioPath, rawTrace],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    )
    if (run.status !== 0 || !existsSync(rawTrace)) {
      throw new Error(
        `Real 1.13c DLL run failed (rc=${String(run.status)}):\n${run.stderr.slice(-4000)}`,
      )
    }
    mkdirSync(OUT_OF_FRAME_PROBES_DIR, { recursive: true })
    writeFileAtomic(
      join(OUT_OF_FRAME_PROBES_DIR, `${PLAYERPOS_PROBE_NAME}.dll-trace.ndjson.gz`),
      gzipSync(readFileSync(rawTrace), { level: 9 }),
    )
    console.log(`${LOG} ${PLAYERPOS_PROBE_NAME}: ${base.scenario.frames} frames`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

async function main(argv: readonly string[]): Promise<void> {
  let only: string | null = null
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--only') {
      only = argv[++i] ?? null
      if (only !== 'q0' && only !== 'playerpos') {
        throw new Error('--only expects q0 or playerpos')
      }
    } else {
      throw new Error(`Unknown option ${argv[i]!}`)
    }
  }
  if (only === null || only === 'q0') await recordQ0PingProbe()
  if (only === null || only === 'playerpos') recordPlayerPosProbe()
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
