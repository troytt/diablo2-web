/**
 * `#2037` real-DLL lockstep regression for a browser-style Single Player session.
 *
 * `tests/fixtures/oracle/play/play-town-walk.d2play.json` is a play recording of a fresh full-DRLG
 * Rogue Encampment game (2 chat lines, 5 walk/run orders, 601 frames) and
 * `play-town-walk.dll-trace.ndjson.gz` is the trace of the same scenario on the real 1.13c
 * `D2Game.dll` / `D2Common.dll` (`tools/oracle/import-play-recording.ts --oracle`).
 * The suite pins that
 * 1. the recorded S2C stream is in exact per-frame lockstep with the DLL from frame 3 on;
 * 2. today's kernel bridge still reproduces the recording byte-for-byte; and
 * 3. every frame's players / monsters (id, class, mode, x, y, unit seed) and the game seed equal
 *    the DLL's.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { UNITS_GetX113c, UNITS_GetY113c } from '../../../src/server/common/unit.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { hexToBytes } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  PLAY_RECORDING_FIRST_LOCKSTEP_FRAME,
  PLAY_RECORDING_INPUT_FRAME_OFFSET,
  PLAY_RECORDING_JOIN_KERNEL_FRAME,
  buildOracleScenarioJson,
  compareOracleWithRecording,
} from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const FIXTURE_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

interface OracleRow {
  readonly frame: number
  readonly gs: readonly [number, number]
  readonly t0: readonly (readonly number[])[]
  readonly t1: readonly (readonly number[])[]
}

function loadBundle(): PlayRecordingBundle113c {
  return parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(FIXTURE_DIR, 'play-town-walk.d2play.json'), 'utf8')),
  )
}

function loadOracleText(): string {
  return gunzipSync(readFileSync(resolve(FIXTURE_DIR, 'play-town-walk.dll-trace.ndjson.gz'))).toString(
    'utf8',
  )
}

describe('[#2037] play recording vs real 1.13c DLL lockstep (Rogue Encampment walk)', () => {
  const bundle = loadBundle()
  const oracleText = loadOracleText()

  it('fixture is a frame-2 join recording with the documented scenario mapping', () => {
    const sc = bundle.scenario
    expect(sc.frames).toBe(601)
    expect(sc.areaId).toBe(1)
    expect(sc.handshakeInputs[0]?.frame).toBe(PLAY_RECORDING_JOIN_KERNEL_FRAME)
    expect(sc.handshakeInputs[0]?.c2s.slice(0, 2)).toBe('68')
    expect(sc.inputs.map((i) => i.c2s.slice(0, 2))).toEqual(['15', '03', '01', '03', '15', '03', '01'])
    const scenario = buildOracleScenarioJson(bundle, bundle.name, 'x.d2s') as {
      frames: number
      inputs: { frame: number }[]
      oracleSnapshot: number[]
    }
    expect(scenario.frames).toBe(sc.frames)
    expect(scenario.oracleSnapshot).toEqual([2])
    expect(scenario.inputs.map((i) => i.frame)).toEqual(
      sc.inputs.map((i) => i.frame + PLAY_RECORDING_INPUT_FRAME_OFFSET),
    )
  })

  it('recorded S2C stream is in exact per-frame lockstep with the real DLL from frame 3 on', () => {
    const report = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames)
    expect(report.firstDivergence).toBeNull()
    expect(report.s2cOutOfFrame).toBe(true)
    expect(report.outOfFrameOraclePackets).toBe(5)
    expect(report.droppedInvisibleRecordingPackets).toBe(0)
    expect(report.firstFrame).toBe(PLAY_RECORDING_FIRST_LOCKSTEP_FRAME)
    expect(report.framesCompared).toBe(599)
    expect(report.matchingFrames).toBe(599)
    // 76 in-frame + 5 post-frame `0x96` WalkVerify packets (#2098 zero-drop F3+ lockstep).
    expect(report.oraclePackets).toBe(81)
    expect(report.recordingPackets).toBe(81)
    // Join burst (strict F2 gate, #2097): every DLL-observable frame-2 packet must be present in exact order.
    expect(report.joinOraclePackets).toBe(90)
    expect(report.joinOraclePacketsMissingFromRecording).toBe(0)
    expect(report.joinOracleMissingPackets).toEqual([])
    expect(report.joinOracleOrderMatches).toBe(true)
    expect(report.joinFirstOrderMismatch).toBeNull()

    // Negative self-check 1: flipping one in-frame recorded S2C byte after the join must be detected.
    const lines = bundle.d2cap.trimEnd().split('\n')
    const idx = lines.findIndex((l) => l.includes('"dir":"s2c"') && l.includes('"hex":"8a'))
    expect(idx).toBeGreaterThan(0)
    const rec = JSON.parse(lines[idx]!) as { hex: string }
    const tampered = lines
      .map((l, i) => (i === idx ? JSON.stringify({ ...rec, hex: `${rec.hex.slice(0, -2)}ff` }) : l))
      .join('\n')
    expect(
      compareOracleWithRecording(oracleText, tampered, bundle.scenario.frames).firstDivergence,
    ).not.toBeNull()

    // Negative self-check 2 (#2098): flipping one post-frame `0x96` WalkVerify byte must be detected.
    const idx96 = lines.findIndex((l) => l.includes('"dir":"s2c"') && l.includes('"hex":"96'))
    expect(idx96).toBeGreaterThan(0)
    const rec96 = JSON.parse(lines[idx96]!) as { hex: string }
    const tampered96 = lines
      .map((l, i) =>
        i === idx96 ? JSON.stringify({ ...rec96, hex: `${rec96.hex.slice(0, -2)}ff` }) : l,
      )
      .join('\n')
    expect(
      compareOracleWithRecording(oracleText, tampered96, bundle.scenario.frames).firstDivergence,
    ).not.toBeNull()
  })

  it('the kernel bridge still reproduces the recording byte-for-byte and matches DLL unit state every frame', async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    expect(mapService.getDrlgBundleData()).not.toBeNull()
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )

    const replay = replayPlayRecording113c(bundle, { resolveAreaBootstrap })
    expect(replay.firstMismatch).toBeNull()
    expect(replay.framesStepped).toBe(bundle.scenario.frames - PLAY_RECORDING_JOIN_KERNEL_FRAME)
    expect(replay.s2cPacketsActual).toBe(replay.s2cPacketsExpected)

    const oracle = new Map<number, OracleRow>()
    const oracleLines = oracleText.split('\n')
    for (let i = 1; i < oracleLines.length; i++) {
      const line = oracleLines[i]!.trim()
      if (line.length === 0) continue
      const row = JSON.parse(line) as OracleRow
      oracle.set(row.frame, row)
    }

    const sc = bundle.scenario
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: sc.charName,
      d2s: playRecordingBase64ToBytes(bundle.d2sBase64),
      difficulty: sc.difficulty,
      mapSeed: sc.seed,
      playersX: sc.playersX,
      resolveAreaBootstrap,
    })
    adapter.onEvent(() => {})
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const unitRows = (unitType: number): string[] => {
      const out: string[] = []
      for (let id = 1; id <= 64; id++) {
        const p = SUNIT_GetServerUnit113c(m, pGame, unitType, id) >>> 0
        if (p === 0) continue
        out.push(
          [
            id,
            m.u32((p + 0x04) >>> 0),
            m.u32((p + 0x10) >>> 0),
            UNITS_GetX113c(m, p),
            UNITS_GetY113c(m, p),
            m.u32((p + 0x20) >>> 0),
            m.u32((p + 0x24) >>> 0),
          ].join(','),
        )
      }
      return out
    }
    const assertFrame = (): void => {
      const frame = adapter.bridge.frame
      const row = oracle.get(frame)
      expect(row, `DLL trace row F${frame}`).toBeDefined()
      expect(
        [m.u32((pGame + 0xd0) >>> 0), m.u32((pGame + 0xd4) >>> 0)],
        `game seed F${frame}`,
      ).toEqual(row!.gs)
      expect(unitRows(0), `players F${frame}`).toEqual(row!.t0.map((r) => r.slice(0, 7).join(',')))
      expect(unitRows(1), `monsters F${frame}`).toEqual(row!.t1.map((r) => r.slice(0, 7).join(',')))
    }

    expect(adapter.bridge.frame).toBe(PLAY_RECORDING_JOIN_KERNEL_FRAME)
    assertFrame()
    let cursor = 0
    let framesChecked = 1
    while (adapter.bridge.frame < sc.frames) {
      while (cursor < sc.inputs.length && sc.inputs[cursor]!.frame <= adapter.bridge.frame) {
        expect(
          adapter.bridge.feedC2SPacket(adapter.handle.clientId, hexToBytes(sc.inputs[cursor]!.c2s)),
        ).toBe(true)
        cursor++
      }
      adapter.bridge.stepFrame()
      assertFrame()
      framesChecked++
    }
    expect(cursor).toBe(sc.inputs.length)
    expect(framesChecked).toBe(600)
  })
})
