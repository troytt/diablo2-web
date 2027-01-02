/**
 * `#2037` / `#2053` / `#2067` play-recording fixtures (manual `tests/fixtures/oracle/play/recordings/`
 * and K7/K8 bot directory audit + shard exhaustiveness + parameterized unit tests).
 *
 * Per-Act bot recording replays are sharded across parallel Vitest files:
 * - `tests/oracle/play/play-bot-act1-113c.test.ts` (`G1..G6`)
 * - `tests/oracle/play/play-bot-act2-113c.test.ts` (`A2G1..A2G5`)
 * - `tests/oracle/play/play-bot-act3-113c.test.ts` (`A3G1..A3G4`)
 * - `tests/oracle/play/play-bot-act4-113c.test.ts` (`A4G1..A4G2`)
 * - `tests/oracle/play/play-bot-act5-113c.test.ts` (`A5G1..A5G5`)
 * - `tests/oracle/play/play-bot-cow-113c.test.ts` (`COW`)
 *
 * Manual recordings keep 100% strict `#2037` gates (required unique `issue`, 1-to-1 fixtures on
 * disk, exact frame/match counts, exact first packet & unit-state divergence).
 *
 * Bot recordings support optional `issue`, `outcome` (`'zero-divergence' | 'diverged' | 'blocked'`),
 * `exceptionReason` (which requires a positive integer `issue` per Q2), null-safe non-regression
 * via `hasDivergenceRegressed` on BOTH `dllFirstDivergence` and `dllFirstStateDivergence`, and
 * clean empty-manifest (`recordings: []`) handling.
 */

import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { parsePlayRecordingBundle113c } from '../../../src/server-host/index.ts'
import { PLAY_RECORDING_FIRST_LOCKSTEP_FRAME } from '../../../tools/oracle/import-play-recording.ts'
import {
  auditPlayRecordingDirectory,
  resolvePlayRecordingDir,
  upsertPlayRecordingManifestEntry,
  type PlayRecordingManifestEntry,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  BOT_SHARD_GROUPS,
  assertBotShardExhaustivenessAndDisjointness,
  assertPlayRecordingEntry,
  getSharedBootstrapResolver,
  registerPlayRecordingSuite,
} from './play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const PLAY_FIXTURES_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')

registerPlayRecordingSuite({ describe, it }, {
  title: '[#2037] play-recording fixtures vs TS kernel and real 1.13c DLL',
  dir: resolvePlayRecordingDir('manual'),
  mode: 'manual',
})

describe('[#2053] / [#2067] bot play-recording directory audit & per-Act shard exhaustiveness', () => {
  it('bot manifest lists non-blocked fixtures on disk and every recording belongs to exactly one shard', () => {
    const botDir = resolvePlayRecordingDir('bot')
    const audit = auditPlayRecordingDirectory(botDir, 'bot')
    expect(audit.errors).toEqual([])
    expect(Object.keys(BOT_SHARD_GROUPS).sort()).toEqual([
      'act1',
      'act2',
      'act3',
      'act4',
      'act5',
      'cow',
      'k9-a5nmh',
      'k9-core',
      'k9-diff',
      'k9-exp',
      'k9-long',
      'k9-mp',
      'k9-quests',
      'k9-rules',
      'k9-skills',
      'k9-t3',
      'k9-ubers',
      'mp-core',
      'mp-world',
    ])
    assertBotShardExhaustivenessAndDisjointness(audit.manifest.recordings)
  })

  it('rejects missing or unknown groups in shard exhaustiveness guard', () => {
    const base: PlayRecordingManifestEntry = {
      name: 'synthetic-unassigned',
      frames: 10,
      inputs: 0,
      dllFramesCompared: 8,
      dllMatchingFrames: 8,
      dllFirstDivergence: null,
      dllFirstStateDivergence: null,
      outcome: 'zero-divergence',
      cellId: 'synthetic-unassigned',
    }
    expect(() => assertBotShardExhaustivenessAndDisjointness([base])).toThrow()
    expect(() =>
      assertBotShardExhaustivenessAndDisjointness([{ ...base, group: 'G7' }]),
    ).toThrow()
  })
})

describe('[#2053] parameterized bot suite verification with sample bot recordings', () => {
  it('passes with zero-divergence, non-regressed diverged, and blocked bot entries and catches both packet and state regressions', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'd2w-bot-suite-sample-'))
    try {
      const sampleBundlePath = join(PLAY_FIXTURES_ROOT, 'play-town-walk.d2play.json')
      const sampleTracePath = join(PLAY_FIXTURES_ROOT, 'play-town-walk.dll-trace.ndjson.gz')
      const sampleBundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(sampleBundlePath, 'utf8')),
      )
      const resolver = await getSharedBootstrapResolver()

      // 1. Sample zero-divergence bot recording (no issue required)
      const zeroName = 'g1-sample-town-walk'
      writeFileSync(
        join(tmpDir, `${zeroName}.d2play.json`),
        JSON.stringify({ ...sampleBundle, name: zeroName }),
      )
      copyFileSync(sampleTracePath, join(tmpDir, `${zeroName}.dll-trace.ndjson.gz`))
      const zeroEntry: PlayRecordingManifestEntry = {
        name: zeroName,
        frames: sampleBundle.scenario.frames,
        inputs: sampleBundle.scenario.inputs.length,
        dllFramesCompared: sampleBundle.scenario.frames - PLAY_RECORDING_FIRST_LOCKSTEP_FRAME + 1,
        dllMatchingFrames: sampleBundle.scenario.frames - PLAY_RECORDING_FIRST_LOCKSTEP_FRAME + 1,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: 'zero-divergence',
        cellId: zeroName,
        group: 'G1',
        frozenAt: '2026-12-06T00:00:00Z',
      }
      upsertPlayRecordingManifestEntry(tmpDir, zeroEntry)

      // 2. Sample diverged bot recording whose trace has a synthetic unit-state-only mismatch at F20
      //    (packets stay 100% lockstep -> dllFirstDivergence: null, dllFirstStateDivergence: 20).
      const divName = 'g1-sample-state-diverged'
      writeFileSync(
        join(tmpDir, `${divName}.d2play.json`),
        JSON.stringify({ ...sampleBundle, name: divName }),
      )
      const traceLines = gunzipSync(readFileSync(sampleTracePath)).toString('utf8').split('\n')
      const stateTamperedLines = traceLines.map((line) => {
        if (line.startsWith('{"frame":20,')) {
          const row = JSON.parse(line) as { frame: number; t0: number[][] }
          const mutatedT0 = row.t0.map((u, idx) =>
            idx === 0 ? [u[0]!, u[1]!, u[2]!, u[3]! + 1, u[4]!, u[5]!, u[6]!, ...u.slice(7)] : u,
          )
          return JSON.stringify({ ...row, t0: mutatedT0 })
        }
        return line
      })
      writeFileSync(
        join(tmpDir, `${divName}.dll-trace.ndjson.gz`),
        gzipSync(Buffer.from(stateTamperedLines.join('\n'), 'utf8')),
      )
      const divergedEntry: PlayRecordingManifestEntry = {
        name: divName,
        issue: 2060,
        frames: sampleBundle.scenario.frames,
        inputs: sampleBundle.scenario.inputs.length,
        dllFramesCompared: sampleBundle.scenario.frames - PLAY_RECORDING_FIRST_LOCKSTEP_FRAME + 1,
        dllMatchingFrames: sampleBundle.scenario.frames - PLAY_RECORDING_FIRST_LOCKSTEP_FRAME + 1,
        dllFirstDivergence: null,
        dllFirstStateDivergence: 20,
        outcome: 'diverged',
        cellId: divName,
        group: 'G1',
        exceptionReason: 'Synthetic sample state divergence for parameterized bot harness check',
        exceptionKbProof: 'kb/network/d2game-walk-run-packet-gate-113c.md',
      }
      upsertPlayRecordingManifestEntry(tmpDir, divergedEntry)

      // 3. Sample packet-diverged bot recording whose trace has a synthetic S2C mismatch at F15
      //    (unit state stays 100% lockstep -> dllFirstDivergence: 15, dllFirstStateDivergence: null).
      const pktDivName = 'g1-sample-packet-diverged'
      writeFileSync(
        join(tmpDir, `${pktDivName}.d2play.json`),
        JSON.stringify({ ...sampleBundle, name: pktDivName }),
      )
      const packetTamperedLines = traceLines.map((line) => {
        if (line.startsWith('{"frame":15,')) {
          const row = JSON.parse(line) as { frame: number; s2c?: string[] }
          return JSON.stringify({ ...row, s2c: [...(row.s2c ?? []), '8a010203'] })
        }
        return line
      })
      writeFileSync(
        join(tmpDir, `${pktDivName}.dll-trace.ndjson.gz`),
        gzipSync(Buffer.from(packetTamperedLines.join('\n'), 'utf8')),
      )
      const framesCompared = sampleBundle.scenario.frames - PLAY_RECORDING_FIRST_LOCKSTEP_FRAME + 1
      const packetDivergedEntry: PlayRecordingManifestEntry = {
        name: pktDivName,
        issue: 2060,
        frames: sampleBundle.scenario.frames,
        inputs: sampleBundle.scenario.inputs.length,
        dllFramesCompared: framesCompared,
        dllMatchingFrames: framesCompared - 1,
        dllFirstDivergence: 15,
        dllFirstStateDivergence: null,
        outcome: 'diverged',
        cellId: pktDivName,
        group: 'G1',
        exceptionReason: 'Synthetic sample packet divergence for parameterized bot harness check',
        exceptionKbProof: 'kb/network/d2game-walk-run-packet-gate-113c.md',
      }
      upsertPlayRecordingManifestEntry(tmpDir, packetDivergedEntry)

      // 4. Sample blocked bot entry (no .d2play.json or .dll-trace.ndjson.gz on disk)
      const blockedEntry: PlayRecordingManifestEntry = {
        name: 'g2-sample-blocked',
        issue: 2061,
        frames: 0,
        inputs: 0,
        dllFramesCompared: 0,
        dllMatchingFrames: 0,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: 'blocked',
        cellId: 'g2-sample-blocked',
        group: 'G2',
        blockedFunction: '0x6FC81234',
        blockedError: 'Unsupported opcode in synthetic test',
        exceptionReason: 'Documented synthetic blocked cell',
        exceptionKbProof: 'kb/network/d2game-walk-run-packet-gate-113c.md',
      }
      upsertPlayRecordingManifestEntry(tmpDir, blockedEntry)

      // Directory audit passes cleanly with all 3 outcome types.
      const audit = auditPlayRecordingDirectory(tmpDir, 'bot')
      expect(audit.errors).toEqual([])
      expect(audit.manifest.recordings.map((r) => r.name)).toEqual([
        pktDivName,
        divName,
        zeroName,
        'g2-sample-blocked',
      ])

      // All 4 entries verify cleanly through the exact parameterized entry verifier.
      const zeroRes = await assertPlayRecordingEntry(tmpDir, 'bot', zeroEntry, resolver)
      expect(zeroRes?.actualPktDiv).toBeNull()
      expect(zeroRes?.actualStateDiv).toBeNull()

      const divRes = await assertPlayRecordingEntry(tmpDir, 'bot', divergedEntry, resolver)
      expect(divRes?.actualPktDiv).toBeNull()
      expect(divRes?.actualStateDiv).toBe(20)

      const pktDivRes = await assertPlayRecordingEntry(tmpDir, 'bot', packetDivergedEntry, resolver)
      expect(pktDivRes?.actualPktDiv).toBe(15)
      expect(pktDivRes?.actualStateDiv).toBeNull()

      // Improved packet divergence (previous F10 -> actual F15, state still null) also passes.
      const improvedPktEntry: PlayRecordingManifestEntry = {
        ...packetDivergedEntry,
        dllFirstDivergence: 10,
      }
      const improvedPktRes = await assertPlayRecordingEntry(
        tmpDir,
        'bot',
        improvedPktEntry,
        resolver,
      )
      expect(improvedPktRes?.actualPktDiv).toBe(15)
      expect(improvedPktRes?.actualStateDiv).toBeNull()

      const blockedRes = await assertPlayRecordingEntry(tmpDir, 'bot', blockedEntry, resolver)
      expect(blockedRes).toBeNull()

      // Negative controls for unit-state regressions (later -> earlier and null -> F).
      const stricterStateEntry: PlayRecordingManifestEntry = {
        ...divergedEntry,
        dllFirstStateDivergence: 30,
      }
      await expect(
        assertPlayRecordingEntry(tmpDir, 'bot', stricterStateEntry, resolver),
      ).rejects.toThrow()

      const zeroClaimOnStateDiverged: PlayRecordingManifestEntry = {
        ...divergedEntry,
        dllFirstStateDivergence: null,
        outcome: 'zero-divergence',
      }
      await expect(
        assertPlayRecordingEntry(tmpDir, 'bot', zeroClaimOnStateDiverged, resolver),
      ).rejects.toThrow()

      // Negative controls for S2C packet regressions (null -> F and later -> earlier,
      // including when unit state stays lockstep or improves from F25 -> null).
      const zeroClaimOnPacketDiverged: PlayRecordingManifestEntry = {
        ...packetDivergedEntry,
        dllMatchingFrames: framesCompared,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: 'zero-divergence',
      }
      await expect(
        assertPlayRecordingEntry(tmpDir, 'bot', zeroClaimOnPacketDiverged, resolver),
      ).rejects.toThrow()

      const nullPktToDivergedWithStateImproved: PlayRecordingManifestEntry = {
        ...packetDivergedEntry,
        dllMatchingFrames: framesCompared,
        dllFirstDivergence: null,
        dllFirstStateDivergence: 25,
        outcome: 'diverged',
      }
      await expect(
        assertPlayRecordingEntry(tmpDir, 'bot', nullPktToDivergedWithStateImproved, resolver),
      ).rejects.toThrow()

      const stricterPacketEntry: PlayRecordingManifestEntry = {
        ...packetDivergedEntry,
        dllFirstDivergence: 30,
        dllFirstStateDivergence: null,
      }
      await expect(
        assertPlayRecordingEntry(tmpDir, 'bot', stricterPacketEntry, resolver),
      ).rejects.toThrow()

      const stricterPacketWithStateImproved: PlayRecordingManifestEntry = {
        ...packetDivergedEntry,
        dllFirstDivergence: 30,
        dllFirstStateDivergence: 25,
      }
      await expect(
        assertPlayRecordingEntry(tmpDir, 'bot', stricterPacketWithStateImproved, resolver),
      ).rejects.toThrow()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 120_000)
})
