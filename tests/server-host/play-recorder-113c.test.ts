/**
 * `#2037` Single-Player play recorder: zero-perturbation, bundle contents, strict parsing and
 * deterministic TS-kernel replay.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  importPlayRecording,
  compareOracleWithRecording,
} from '../../tools/oracle/import-play-recording.ts'
import {
  bytesToHex,
  parseD2CapJsonl,
  type ClientCommand,
} from '../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  LocalLobbyProvider,
  PLAY_RECORDING_FORMAT_113C,
  PlayRecorder113c,
  exportPlayRecording113c,
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  playRecordingBytesToBase64,
  replayPlayRecording113c,
  sanitizePlayRecordingName113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'

const MAP_SEED = 0x2037beef

function makeInitialD2s(): Uint8Array {
  const seedAdapter = new LocalKernelD2gsAdapter113c({
    charName: 'RecHero',
    classId: 1,
    mapSeed: MAP_SEED,
  })
  return seedAdapter.exportD2s()
}

interface ScriptStep {
  readonly atFrame: number
  readonly cmd?: ClientCommand
  readonly pause?: boolean
}

function buildScript(adapter: LocalKernelD2gsAdapter113c): ScriptStep[] {
  const pPlayer = adapter.handle.getPlayerPtr()
  expect(pPlayer).not.toBe(0)
  const x0 = adapter.bridge.m.u16((adapter.bridge.m.u32((pPlayer + 0x2c) >>> 0) + 0x02) >>> 0)
  const y0 = adapter.bridge.m.u16((adapter.bridge.m.u32((pPlayer + 0x2c) >>> 0) + 0x06) >>> 0)
  return [
    { atFrame: 5, cmd: { type: 'Chat', text: 'hello recorder' } as ClientCommand },
    { atFrame: 12, cmd: { type: 'Move', x: x0 + 4, y: y0 + 3, run: true } as ClientCommand },
    { atFrame: 40, cmd: { type: 'Move', x: x0 - 3, y: y0 + 5, run: false } as ClientCommand },
    { atFrame: 60, pause: true },
    { atFrame: 60, cmd: { type: 'Chat', text: 'while paused' } as ClientCommand },
    { atFrame: 60, pause: false },
    { atFrame: 95, cmd: { type: 'Move', x: x0 + 1, y: y0 - 4, run: true } as ClientCommand },
  ]
}

interface RunResult {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly wireHex: string[]
  readonly finalD2sHex: string
  readonly frame: number
}

function runScript(d2s: Uint8Array, recorder: PlayRecorder113c | undefined, frames: number): RunResult {
  const adapter = new LocalKernelD2gsAdapter113c({
    d2s,
    mapSeed: MAP_SEED,
    ...(recorder !== undefined ? { playRecorder: recorder } : {}),
  })
  const wireHex: string[] = []
  adapter.bridge.onWirePacket((pkt) => {
    wireHex.push(bytesToHex(pkt.wireBytes))
  })
  adapter.onEvent(() => {})
  const script = buildScript(adapter)
  let cursor = 0
  while (adapter.bridge.frame < frames) {
    while (cursor < script.length && script[cursor]!.atFrame <= adapter.bridge.frame) {
      const step = script[cursor++]!
      if (step.pause !== undefined) {
        adapter.setPaused(step.pause)
        if (step.pause) {
          // A paused tick must pump inbound queues without advancing the frame.
          const before = adapter.bridge.frame
          adapter.tick(40)
          expect(adapter.bridge.frame).toBe(before)
        }
      } else if (step.cmd !== undefined) {
        adapter.send(step.cmd)
        if (adapter.isPaused()) adapter.tick(40)
      }
    }
    adapter.stepFrame()
  }
  return {
    adapter,
    wireHex,
    finalD2sHex: bytesToHex(adapter.exportD2s()),
    frame: adapter.bridge.frame,
  }
}

describe('[#2037] Single-Player play recorder', () => {
  const initialD2s = makeInitialD2s()
  const FRAMES = 140

  it('is off by default and exportPlayRecording throws explicitly', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ d2s: initialD2s, mapSeed: MAP_SEED })
    expect(adapter.playRecorder).toBeNull()
    expect(() => exportPlayRecording113c(adapter)).toThrow(/not started with play recording enabled/)
  })

  it('recording on vs off is zero-perturbation: identical S2C wire bytes, frame and final .d2s', () => {
    const off = runScript(initialD2s, undefined, FRAMES)
    const on = runScript(initialD2s, new PlayRecorder113c(), FRAMES)
    expect(off.wireHex.length).toBeGreaterThan(5)
    expect(on.wireHex).toEqual(off.wireHex)
    expect(on.frame).toBe(off.frame)
    expect(on.finalD2sHex).toBe(off.finalD2sHex)
    expect(on.adapter.lastSavedD2s !== undefined).toBe(off.adapter.lastSavedD2s !== undefined)
  })

  it('exports a self-contained bundle: initial .d2s, frame-stamped C2S and full-session .d2cap', () => {
    const run = runScript(initialD2s, new PlayRecorder113c(), FRAMES)
    const bundle = exportPlayRecording113c(run.adapter, { name: 'Rec Hero #1' })
    expect(bundle.format).toBe(PLAY_RECORDING_FORMAT_113C)
    expect(bundle.name).toBe('rec-hero-1')
    expect(bundle.scenario.seed).toBe(MAP_SEED)
    expect(bundle.scenario.frames).toBe(FRAMES)
    expect(bundle.scenario.charName).toBe('RecHero')
    expect(bundle.scenario.charClass).toBe(1)
    expect(bundle.scenario.difficulty).toBe(0)
    expect(bundle.scenario.playersX).toBe(1)
    expect(bundle.scenario.save).toBe('rec-hero-1.d2s')
    expect(bytesToHex(playRecordingBase64ToBytes(bundle.d2sBase64))).toBe(bytesToHex(initialD2s))

    // Handshake C2S (0x68 GameLogon, 0x6B EnterGame, 0x6D Ping) is kept apart from scenario inputs.
    const handshakeOpcodes = bundle.scenario.handshakeInputs.map((i) => i.c2s.slice(0, 2))
    expect(handshakeOpcodes).toContain('68')
    expect(handshakeOpcodes).toContain('6b')
    for (const i of bundle.scenario.handshakeInputs) expect(i.frame).toBe(0)

    // 2 chats + 3 moves, stamped with the kernel frame they were enqueued at.
    const inputs = bundle.scenario.inputs
    expect(inputs.map((i) => i.frame)).toEqual([5, 12, 40, 60, 95])
    expect(inputs.map((i) => i.c2s.slice(0, 2))).toEqual(['15', '03', '01', '15', '03'])
    for (const i of inputs) expect(i.queue).toBe(1)
    expect(inputs.map((i) => i.paused === true)).toEqual([false, false, false, true, false])

    // .d2cap starts at the very first handshake packet (never drops the head) and is deterministic.
    const cap = parseD2CapJsonl(bundle.d2cap)
    expect(cap.header?.format).toBe('d2cap-v1')
    expect(cap.header?.server).toBe('local-d2kern-113c')
    expect(cap.header?.createdAt).toBe('1970-01-01T00:00:00.000Z')
    const firstC2s = cap.records.find((r) => r.dir === 'c2s')
    expect(firstC2s?.hex.slice(0, 2)).toBe('68')
    expect(cap.records.filter((r) => r.dir === 's2c').length).toBeGreaterThan(20)
    expect(cap.records.filter((r) => r.dir === 'c2s').length).toBe(
      bundle.scenario.handshakeInputs.length + inputs.length,
    )
    expect((run.adapter.playRecorder as PlayRecorder113c).packetCount).toBe(cap.records.length)

    const again = runScript(initialD2s, new PlayRecorder113c(), FRAMES)
    expect(JSON.stringify(exportPlayRecording113c(again.adapter, { name: 'Rec Hero #1' }))).toBe(
      JSON.stringify(bundle),
    )
    // Export is a non-destructive snapshot: the game keeps running and a later export is longer.
    run.adapter.stepFrames(10)
    expect(exportPlayRecording113c(run.adapter).scenario.frames).toBe(FRAMES + 10)
  })

  it('replays deterministically on the TS kernel with zero S2C divergence, and detects tampering', () => {
    const run = runScript(initialD2s, new PlayRecorder113c(), FRAMES)
    const bundle = parsePlayRecordingBundle113c(
      JSON.parse(JSON.stringify(exportPlayRecording113c(run.adapter))),
    )
    const res = replayPlayRecording113c(bundle)
    expect(res.firstMismatch).toBeNull()
    expect(res.framesStepped).toBe(FRAMES)
    expect(res.inputsFed).toBe(5)
    expect(res.s2cPacketsActual).toBe(res.s2cPacketsExpected)
    expect(res.s2cBytesCompared).toBeGreaterThan(200)
    expect(bytesToHex(res.finalD2s)).toBe(run.finalD2sHex)

    // Negative self-checks: a changed input, a dropped S2C record and a flipped S2C byte must all fail.
    const moved: PlayRecordingBundle113c = {
      ...bundle,
      scenario: {
        ...bundle.scenario,
        inputs: bundle.scenario.inputs.map((i, idx) => (idx === 1 ? { ...i, frame: i.frame + 9 } : i)),
      },
    }
    expect(replayPlayRecording113c(moved).firstMismatch).not.toBeNull()

    const lines = bundle.d2cap.trimEnd().split('\n')
    const lastS2c = lines.map((l) => l.includes('"dir":"s2c"')).lastIndexOf(true)
    expect(lastS2c).toBeGreaterThan(0)
    const dropped = { ...bundle, d2cap: lines.filter((_, i) => i !== lastS2c).join('\n') + '\n' }
    expect(replayPlayRecording113c(dropped).firstMismatch?.kind).toBe('s2c-count')

    const rec = JSON.parse(lines[lastS2c]!) as { hex: string }
    const flippedHex = rec.hex.slice(0, -1) + (rec.hex.endsWith('0') ? '1' : '0')
    const flipped = {
      ...bundle,
      d2cap: lines.map((l, i) => (i === lastS2c ? JSON.stringify({ ...rec, hex: flippedHex }) : l)).join('\n') + '\n',
    }
    expect(replayPlayRecording113c(flipped).firstMismatch?.kind).toBe('s2c-record')
  })

  it('LocalLobbyProvider.enterGame records only when recordPlay is requested, and rejects the legacy backend', async () => {
    const lobby = new LocalLobbyProvider()
    await lobby.createCharacter({ name: 'LobbyRec', classId: 3 })
    const plain = await lobby.enterKernelGame({ charName: 'LobbyRec' })
    expect(plain.playRecorder).toBeNull()
    plain.leave()

    const recorded = await lobby.enterKernelGame({ charName: 'LobbyRec', recordPlay: true })
    expect(recorded.playRecorder).not.toBeNull()
    recorded.stepFrames(30)
    const bundle = exportPlayRecording113c(recorded)
    expect(bundle.scenario.charName).toBe('LobbyRec')
    expect(bundle.scenario.charClass).toBe(3)
    expect(bundle.scenario.frames).toBe(30)
    expect(bundle.name).toMatch(/^play-lobbyrec-[0-9a-f]{8}$/)
    expect(replayPlayRecording113c(bundle).firstMismatch).toBeNull()
    recorded.leave()

    await expect(
      lobby.enterGame({ charName: 'LobbyRec', backend: 'legacy' as never, recordPlay: true }),
    ).rejects.toThrow(/Unsupported Single-Player backend "legacy": only "d2kern-113c" is supported/)
  })

  it('CLI importer splits a bundle into .d2s + Oracle scenario JSON + .d2cap', async () => {
    const run = runScript(initialD2s, new PlayRecorder113c(), 60)
    const bundle = exportPlayRecording113c(run.adapter, { name: 'cli-split' })
    const dir = mkdtempSync(join(tmpdir(), 'play-rec-import-'))
    try {
      const bundlePath = join(dir, 'cli-split.d2play.json')
      writeFileSync(bundlePath, JSON.stringify(bundle))
      const out = await importPlayRecording({ bundlePath, outDir: join(dir, 'out') })
      expect(out.name).toBe('cli-split')
      expect(out.oracleTracePath).toBeNull()
      expect(bytesToHex(new Uint8Array(readFileSync(out.d2sPath)))).toBe(bytesToHex(initialD2s))
      expect(readFileSync(out.d2capPath, 'utf8')).toBe(bundle.d2cap)
      const scenario = JSON.parse(readFileSync(out.scenarioPath, 'utf8')) as Record<string, any>
      expect(scenario.name).toBe('cli-split')
      expect(scenario.seed).toBe(MAP_SEED)
      expect(scenario.frames).toBe(60)
      expect(scenario.oracleSnapshot).toEqual([2])
      expect(scenario.charName).toBe('RecHero')
      expect(scenario.save).toBe(out.d2sPath)
      expect(scenario.inputs).toEqual(
        bundle.scenario.inputs.map((i) => ({ frame: i.frame + 1, c2s: i.c2s })),
      )
      expect(existsSync(join(dir, 'out', 'cli-split.dll-trace.ndjson.gz'))).toBe(false)
      writeFileSync(bundlePath, JSON.stringify({ ...bundle, format: 'nope' }))
      await expect(importPlayRecording({ bundlePath, outDir: join(dir, 'out2') })).rejects.toThrow(
        /Unsupported play recording format/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('compareOracleWithRecording maps frames, drops oracle-invisible opcodes and reports divergence', () => {
    const header = '{"format":"d2cap-v1","createdAt":"x","server":"s"}'
    const cap = [
      header,
      '{"t":1080,"conn":"game","dir":"s2c","hex":"0100"}',
      '{"t":1080,"conn":"game","dir":"s2c","hex":"ac01"}',
      '{"t":1080,"conn":"game","dir":"c2s","hex":"6b"}',
      '{"t":1200,"conn":"game","dir":"s2c","hex":"26aa"}',
      '{"t":1200,"conn":"game","dir":"s2c","hex":"96ff"}',
      '{"t":1360,"conn":"game","dir":"s2c","hex":"8a01"}',
      '{"t":1360,"conn":"game","dir":"s2c","hex":"6701"}',
    ].join('\n')
    const oracle = (f9: string[]): string =>
      [
        '{"schema":"d2oracle/1"}',
        '{"frame":1,"s2c":[]}',
        '{"frame":2,"s2c":["ac01","5b00"]}',
        ...[3, 4, 5, 6, 7, 8].map((f) => `{"frame":${f},"s2c":${f === 5 ? '["26aa"]' : '[]'}}`),
        `{"frame":9,"s2c":${JSON.stringify(f9)}}`,
        '{"frame":10,"s2c":[]}',
      ].join('\n')
    const ok = compareOracleWithRecording(oracle(['8a01', '6701']), cap, 10, { legacyInFrameOnlyTrace: true })
    expect(ok.firstDivergence).toBeNull()
    expect(ok.framesCompared).toBe(8)
    expect(ok.matchingFrames).toBe(8)
    expect(ok.oraclePackets).toBe(3)
    expect(ok.recordingPackets).toBe(3)
    expect(ok.joinOraclePackets).toBe(2)
    expect(ok.joinOraclePacketsMissingFromRecording).toBe(1)

    // Order matters, bytes matter, and a short trace is an explicit error.
    expect(compareOracleWithRecording(oracle(['6701', '8a01']), cap, 10, { legacyInFrameOnlyTrace: true }).firstDivergence?.frame).toBe(9)
    expect(compareOracleWithRecording(oracle(['8a01', '6702']), cap, 10, { legacyInFrameOnlyTrace: true }).firstDivergence?.frame).toBe(9)
    expect(compareOracleWithRecording(oracle(['8a01']), cap, 10, { legacyInFrameOnlyTrace: true }).matchingFrames).toBe(7)
    expect(() => compareOracleWithRecording(oracle(['8a01', '6701']), cap, 11, { legacyInFrameOnlyTrace: true })).toThrow(/no frame 11/)
  })

  it('parsePlayRecordingBundle113c and helpers reject malformed input explicitly', () => {
    const run = runScript(initialD2s, new PlayRecorder113c(), 20)
    const good = JSON.parse(JSON.stringify(exportPlayRecording113c(run.adapter))) as Record<string, any>
    expect(() => parsePlayRecordingBundle113c(good)).not.toThrow()
    expect(() => parsePlayRecordingBundle113c(null)).toThrow(/not an object/)
    expect(() => parsePlayRecordingBundle113c({ ...good, format: 'd2play-v0' })).toThrow(/Unsupported/)
    expect(() => parsePlayRecordingBundle113c({ ...good, name: '../evil' })).toThrow(/invalid name/)
    expect(() =>
      parsePlayRecordingBundle113c({ ...good, scenario: { ...good.scenario, difficulty: 3 } }),
    ).toThrow(/difficulty/)
    expect(() =>
      parsePlayRecordingBundle113c({
        ...good,
        scenario: { ...good.scenario, inputs: [{ frame: 3, queue: 1, c2s: 'zz' }] },
      }),
    ).toThrow(/malformed/)
    expect(() =>
      parsePlayRecordingBundle113c({
        ...good,
        scenario: {
          ...good.scenario,
          inputs: [
            { frame: 9, queue: 1, c2s: '40' },
            { frame: 3, queue: 1, c2s: '40' },
          ],
        },
      }),
    ).toThrow(/backwards/)
    expect(() => sanitizePlayRecordingName113c('***')).toThrow(/no \[a-z0-9\]/)
    expect(() => playRecordingBase64ToBytes('abc')).toThrow(/length/)
    const sample = Uint8Array.from([0, 1, 2, 253, 254, 255, 7])
    for (let n = 0; n <= sample.length; n++) {
      const part = sample.subarray(0, n)
      expect(bytesToHex(playRecordingBase64ToBytes(playRecordingBytesToBase64(part)))).toBe(
        bytesToHex(part),
      )
    }
    const rec = new PlayRecorder113c()
    expect(() => rec.exportBundle({ frames: 0 })).toThrow(/before begin/)
  })
})
