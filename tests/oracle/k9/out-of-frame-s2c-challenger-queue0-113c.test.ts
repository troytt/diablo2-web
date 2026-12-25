/**
 * `#2098` (`[K9-4]`) Gate 2 challenger FINDING (expected RED on `890bb074`): F3+ Queue-0
 * `C2S 0x6D -> S2C 0x8F` cannot be verified end to end on real data.
 *
 * Authentic real-DLL observations (headless `d2host-113c.exe` + `d2oracle.dll` built from the
 * `#2098` sources, `play-town-walk` scenario, run twice with byte-identical output):
 *
 * - `oracleQueue0: [[12, ping], [68, ping]]` changes the committed `play-town-walk` trace in exactly
 *   two places: rows 12 and 68 gain `"s2cPre":["8f" + 32 x "00"]`. Nothing else differs.
 * - The same ping passed as a gameplay input (`in 12 6d...`, which is what
 *   `buildOracleScenarioJson` emits for every recorded input today) produces NO `0x8F` at all.
 *
 * The TS kernel answers a Queue-0 ping immediately, i.e. after the last completed frame `n`
 * (`[..frame n in-frame.., ..frame n post-frame.., 8f]`), while the real DLL answers it in the
 * next `p_RecvPackets()`, i.e. in `s2cPre` of frame `n + 1`. The lockstep compares recording frame
 * `f` against `[s2cPre(f), s2c(f), s2cPost(f)]`, so no `q0` frame mapping can match a frame that
 * also carries other packets.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { hexToBytes, parseD2CapJsonl } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  PLAY_RECORDING_INPUT_FRAME_OFFSET,
  buildOracleScenarioJson,
  compareOracleWithRecording,
} from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const PLAY_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

const PING = `6d${'00'.repeat(12)}`
const PONG = `8f${'00'.repeat(32)}`
/** Kernel frames after which the client ping arrives (frame 11 carries `0x26`, 67 is idle). */
const PING_KERNEL_FRAMES: readonly number[] = [11, 67]

/** Re-run the committed `play-town-walk` inputs on the live TS kernel, adding Queue-0 pings. */
async function recordTownWalkWithPings(): Promise<PlayRecordingBundle113c> {
  const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(
    createMapServiceAreaLevelSource(mapService),
  )
  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(PLAY_ROOT, 'play-town-walk.d2play.json'), 'utf8')),
  )
  const sc = bundle.scenario
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: sc.charName,
    d2s: playRecordingBase64ToBytes(bundle.d2sBase64),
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
      expect(adapter.bridge.feedC2SPacket(clientId, hexToBytes(sc.inputs[cursor]!.c2s))).toBe(true)
      cursor++
    }
    if (PING_KERNEL_FRAMES.includes(frame)) {
      expect(adapter.bridge.feedC2SPacket(clientId, hexToBytes(PING))).toBe(true)
    }
  }
  while (adapter.bridge.frame < sc.frames) {
    feedDue()
    adapter.bridge.stepFrame()
  }
  feedDue()
  return exportPlayRecording113c(adapter, { name: bundle.name })
}

/** Authentic real-DLL trace for `oracleQueue0` pings delivered ahead of the given DLL frames. */
function realDllTraceWithQueue0Pongs(dllFrames: readonly number[]): string {
  const lines = gunzipSync(readFileSync(resolve(PLAY_ROOT, 'play-town-walk.dll-trace.ndjson.gz')))
    .toString('utf8')
    .split('\n')
  return lines
    .map((line, i) => {
      if (i === 0 || line.trim().length === 0) return line
      const row = JSON.parse(line) as { frame: number; s2cPre?: string[] }
      if (!dllFrames.includes(row.frame)) return line
      expect(row.s2cPre).toBeUndefined()
      // Key order mirrors `d2oracle.c` (`s2cPre` is written right before `s2c`).
      return line.replace(',"s2c":[', `,"s2cPre":["${PONG}"],"s2c":[`)
    })
    .join('\n')
}

describe('[#2098 challenger FINDING] F3+ Queue-0 0x6D -> 0x8F against authentic real-DLL q0 traces', () => {
  it('a live TS session with in-game Queue-0 pings is in lockstep with the real DLL fed the same pings', async () => {
    const recorded = await recordTownWalkWithPings()
    const sc = recorded.scenario

    // The recorder keeps the pings as Queue-0 inputs stamped with the last completed frame.
    const queue0 = sc.inputs.filter((i) => i.queue === 0)
    expect(queue0.map((i) => `${i.frame}:${i.c2s}`)).toEqual(
      PING_KERNEL_FRAMES.map((f) => `${f}:${PING}`),
    )
    // The TS kernel answered both pings with the DLL's exact 33-byte pong.
    const pongs = parseD2CapJsonl(recorded.d2cap).records.filter(
      (r) => r.conn === 'game' && r.dir === 's2c' && r.hex.toLowerCase() === PONG && r.t > 1080,
    )
    expect(pongs.length).toBe(PING_KERNEL_FRAMES.length)

    // Repo-wide input mapping: an input recorded at kernel frame `n` reaches the DLL as scenario
    // frame `n + PLAY_RECORDING_INPUT_FRAME_OFFSET`.
    const dllFrames = PING_KERNEL_FRAMES.map((f) => f + PLAY_RECORDING_INPUT_FRAME_OFFSET)
    expect(dllFrames).toEqual([12, 68])
    const report = compareOracleWithRecording(
      realDllTraceWithQueue0Pongs(dllFrames),
      recorded.d2cap,
      sc.frames,
    )
    expect(report.s2cOutOfFrame).toBe(true)
    expect(report.droppedInvisibleRecordingPackets).toBe(0)
    expect(
      report.firstDivergence === null
        ? null
        : {
            frame: report.firstDivergence.frame,
            realDll: report.firstDivergence.oracle.map((h) => h.slice(0, 2)),
            recording: report.firstDivergence.recording.map((h) => h.slice(0, 2)),
          },
      'TS Queue-0 pongs vs authentic real-DLL s2cPre pongs',
    ).toBeNull()
    expect(report.matchingFrames).toBe(report.framesCompared)
  }, 180_000)

  it('the oracle scenario built from such a recording delivers the pings on Queue 0, not as gameplay inputs', async () => {
    const recorded = await recordTownWalkWithPings()
    const scenario = buildOracleScenarioJson(recorded, 'play-town-walk-q0', 'unused.d2s') as {
      inputs: { frame: number; c2s: string }[]
      oracleQueue0?: unknown
    }
    // Real DLL: `in <frame> 6d...` (gameplay queue) yields no `0x8F` at all.
    expect(
      scenario.inputs.filter((i) => i.c2s.toLowerCase().startsWith('6d')),
      'Queue-0 pings emitted as gameplay `inputs`',
    ).toEqual([])
    const q0 = Array.isArray(scenario.oracleQueue0) ? (scenario.oracleQueue0 as unknown[]) : []
    const flat = q0.map((entry) => {
      if (Array.isArray(entry)) return `${String(entry[0])}:${String(entry[1]).toLowerCase()}`
      const e = entry as { frame?: unknown; c2s?: unknown; hex?: unknown }
      return `${String(e.frame)}:${String(e.c2s ?? e.hex).toLowerCase()}`
    })
    expect(flat).toEqual(
      PING_KERNEL_FRAMES.map((f) => `${f + PLAY_RECORDING_INPUT_FRAME_OFFSET}:${PING}`),
    )
  }, 180_000)
})
