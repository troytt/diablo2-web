/**
 * `#2058`: Unit & real-fixture integration tests for `tools/oracle/cluster-play-divergences.ts`.
 *
 * 100% hermetic (zero git-history dependencies, zero Wine execution): verifies real KB markdown
 * parsing across all 176 S2C opcodes (122 server-reachable), packet/unit-state/blocked classifiers,
 * impact ranking, early unit-state precursor detection via live TS kernel replay, CLI parsing, and
 * Markdown/JSON formatting.
 */

import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { parsePlayRecordingBundle113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  DEFAULT_S2C_OPCODES_KB_PATH,
  classifyFirstPacketDivergence,
  classifyUnitStateDivergence,
  clusterPlayDivergences,
  compareClustersForRanking,
  extractBlockedVa,
  formatClusterReportMarkdown,
  loadDefaultS2cOpcodeTable,
  normalizeBlockedErrorClass,
  parseClusterPlayDivergencesCli,
  parseS2cOpcodeTable,
  type DivergenceCluster,
} from '../../../tools/oracle/cluster-play-divergences.ts'
import { PLAY_RECORDING_FIRST_LOCKSTEP_FRAME } from '../../../tools/oracle/import-play-recording.ts'
import {
  upsertPlayRecordingManifestEntry,
  type PlayRecordingManifestEntry,
} from '../../../tools/oracle/play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const PLAY_FIXTURES_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')

function mutateTraceFrame(
  traceText: string,
  targetFrame: number,
  mutator: (row: Record<string, unknown>) => Record<string, unknown>,
): string {
  let mutated = false
  const lines = traceText.split('\n').map((line) => {
    if (!line.startsWith(`{"frame":${targetFrame},`)) return line
    mutated = true
    const row = JSON.parse(line) as Record<string, unknown>
    return JSON.stringify(mutator(row))
  })
  if (!mutated) {
    throw new Error(`Could not find frame ${targetFrame} in trace`)
  }
  return lines.join('\n')
}

function appendExtraS2cToD2cap(d2capText: string, frame: number, hex: string): string {
  const t = 1000 + 40 * frame
  const record = JSON.stringify({ t, conn: 'game', dir: 's2c', hex })
  const trimmed = d2capText.endsWith('\n') ? d2capText : `${d2capText}\n`
  return `${trimmed}${record}\n`
}

describe('[#2058] S2C opcode -> D2Game.dll builder VA parser', () => {
  it('parses real kb/network/d2gs-s2c-reachable-opcodes-113c.md across all 176 opcodes and 122 server-reachable opcodes', () => {
    const table = loadDefaultS2cOpcodeTable()
    expect(table.size).toBe(176)

    const reachable = [...table.values()].filter((info) => info.reachable)
    const excluded = [...table.values()].filter((info) => !info.reachable)
    expect(reachable.length).toBe(122)
    expect(excluded.length).toBe(54)

    for (const info of reachable) {
      expect(info.primaryVa, `${info.opcodeHex} (${info.name}) must have primaryVa`).not.toBeNull()
      expect(info.constructorVas.length).toBeGreaterThan(0)
      if (info.opcode === 0xaf) {
        expect(info.primaryVa).toBe('0x6FBF6560')
        expect(info.constructorVas).toEqual(['0x6FBF6560', '0x6FBF6540', '0x6FBF7540'])
      } else {
        expect(info.primaryVa).toMatch(/^0x6F[CD][0-9A-F]{5}$/)
        for (const va of info.constructorVas) {
          expect(va).toMatch(/^0x6F[CD][0-9A-F]{5}$/)
        }
      }
    }

    for (const info of excluded) {
      expect(info.primaryVa).toBeNull()
      expect(info.constructorVas).toEqual([])
    }

    // Verify exact multi-builder and single-builder opcodes without call-site false positives.
    const op0f = table.get(0x0f)!
    expect(op0f.name).toBe('PlayerMove')
    expect(op0f.primaryVa).toBe('0x6FCEBA20')
    expect(op0f.primarySymbol).toBe('NET_SendUnitMovePacket0F113c_6FCEBA20')
    expect(op0f.constructorVas).toEqual(['0x6FCEBA20', '0x6FCEE150'])

    const op6d = table.get(0x6d)!
    expect(op6d.name).toBe('NPCStop')
    expect(op6d.primaryVa).toBe('0x6FCABFC0')
    expect(op6d.primarySymbol).toBe('D2GAME_PACKET_SendUnitStop')

    const op4c = table.get(0x4c)!
    expect(op4c.name).toBe('UnitUseSkillOnTarget')
    expect(op4c.primaryVa).toBe('0x6FCAD210')
    expect(op4c.primarySymbol).toBe('NET_SendUnitTargetedSkillAction')
    expect(op4c.constructorVas).toEqual(['0x6FCAD210'])

    const op4d = table.get(0x4d)!
    expect(op4d.name).toBe('UnitUseSkill')
    expect(op4d.primaryVa).toBe('0x6FCAD210')
    expect(op4d.primarySymbol).toBe('NET_SendUnitTargetedSkillAction')
    expect(op4d.constructorVas).toEqual(['0x6FCAD210', '0x6FCEE310', '0x6FD134C0'])

    const op28 = table.get(0x28)!
    expect(op28.name).toBe('QuestInfo')
    expect(op28.primaryVa).toBe('0x6FC54C00')
    expect(op28.primarySymbol).toBe('QUESTS_SendPlayerQuestLogPacket28')
    expect(op28.constructorVas).toEqual(['0x6FC54C00', '0x6FCAAD40'])

    // Multi-callsite single function (`@ 0x6FC4DAA5, 0x6FC4DB0F`) must not include callsite VA.
    const op04 = table.get(0x04)!
    expect(op04.constructorVas).toEqual(['0x6FC4D9B0'])

    // Direct buffer write (`0x16`) without `@` must still extract `0x6FCAA2A0`.
    const op16 = table.get(0x16)!
    expect(op16.primaryVa).toBe('0x6FCAA2A0')
    expect(op16.primarySymbol).toBe('NET_FlushPacket16_GroundUnitBatch_6FCAA2A0')
  })

  it('rejects malformed, incomplete, duplicate, or VA-less reachable KB markdown rows loudly', () => {
    const header = [
      '| Opcode | Status | D2Net Size | Name | DLL Evidence / Notes |',
      '| --- | --- | --- | --- | --- |',
    ].join('\n')

    expect(() => parseS2cOpcodeTable('# No table here\n')).toThrow(/Could not locate/)

    expect(() =>
      parseS2cOpcodeTable(`${header}\n| \`0x0F\` | reachable | 16 | PlayerMove |\n`, {
        requireFullTable: false,
      }),
    ).toThrow(/expected 5/)

    expect(() =>
      parseS2cOpcodeTable(
        `${header}\n| \`0xGG\` | reachable | 16 | BadOp | [G] D2Game.dll \`0x6FCEBA20\` @ \`0x6FCEBAF3\`. |\n`,
        { requireFullTable: false },
      ),
    ).toThrow(/Invalid S2C opcode/)

    expect(() =>
      parseS2cOpcodeTable(
        `${header}\n| \`0x0F\` | bogus-status | 16 | PlayerMove | [G] D2Game.dll \`0x6FCEBA20\` @ \`0x6FCEBAF3\`. |\n`,
        { requireFullTable: false },
      ),
    ).toThrow(/Unknown S2C opcode status/)

    expect(() =>
      parseS2cOpcodeTable(
        `${header}\n| \`0x0F\` | reachable | 16 | PlayerMove | [G] D2Game.dll missing address. |\n`,
        { requireFullTable: false },
      ),
    ).toThrow(/no parseable server builder VA/)

    expect(() =>
      parseS2cOpcodeTable(
        `${header}\n| \`0x0F\` | reachable | 16 | PlayerMove | [G] D2Game.dll \`0x6FCEBA20\` @ \`0x6FCEBAF3\`. |\n| \`0x0F\` | reachable | 16 | PlayerMove | [G] D2Game.dll \`0x6FCEBA20\` @ \`0x6FCEBAF3\`. |\n`,
        { requireFullTable: false },
      ),
    ).toThrow(/Duplicate S2C opcode/)

    expect(() =>
      parseS2cOpcodeTable(
        `${header}\n| \`0x0F\` | reachable | 16 | PlayerMove | [G] D2Game.dll \`0x6FCEBA20\` @ \`0x6FCEBAF3\`. |\n`,
      ),
    ).toThrow(/incomplete/)
  })
})

describe('[#2058] packet, unit-state, blocked classifiers & impact ranking', () => {
  const opcodeTable = loadDefaultS2cOpcodeTable()

  it('classifies payload-mismatch, opcode-mismatch (incl. swapped order), missing-ts, and extra-ts', () => {
    const payloadDiv = classifyFirstPacketDivergence(
      {
        frame: 42,
        oracle: ['0f000100000001001000200000100020'],
        recording: ['0f000100000001001100200000100020'],
      },
      opcodeTable,
    )
    expect(payloadDiv.kind).toBe('payload-mismatch')
    expect(payloadDiv.packetIndex).toBe(0)
    expect(payloadDiv.opcodeHex).toBe('0x0F')
    expect(payloadDiv.primaryVa).toBe('0x6FCEBA20')
    expect(payloadDiv.firstDifferingByteOffset).toBe(8)
    expect(payloadDiv.swappedOrder).toBe(false)

    const swappedDiv = classifyFirstPacketDivergence(
      {
        frame: 587,
        oracle: [
          '681a000000007b106113011200000001000d6e000c',
          '69160000000972106f130000',
        ],
        recording: [
          '69160000000972106f130000',
          '681a000000007b106113011200000001000d6e000c',
        ],
      },
      opcodeTable,
    )
    expect(swappedDiv.kind).toBe('opcode-mismatch')
    expect(swappedDiv.opcodeHex).toBe('0x68')
    expect(swappedDiv.oracleOpcodeHex).toBe('0x68')
    expect(swappedDiv.recordingOpcodeHex).toBe('0x69')
    expect(swappedDiv.primaryVa).toBe('0x6FCAD990')
    expect(swappedDiv.swappedOrder).toBe(true)

    const missingDiv = classifyFirstPacketDivergence(
      {
        frame: 491,
        oracle: ['6d010000001000200001', '7f006400120000000200'],
        recording: ['6d010000001000200001'],
      },
      opcodeTable,
    )
    expect(missingDiv.kind).toBe('missing-ts')
    expect(missingDiv.packetIndex).toBe(1)
    expect(missingDiv.opcodeHex).toBe('0x7F')
    expect(missingDiv.primaryVa).toBe('0x6FCAE2A0')

    const extraDiv = classifyFirstPacketDivergence(
      {
        frame: 3,
        oracle: [],
        recording: ['a800010000000e325ef97ccdf80f'],
      },
      opcodeTable,
    )
    expect(extraDiv.kind).toBe('extra-ts')
    expect(extraDiv.packetIndex).toBe(0)
    expect(extraDiv.opcodeHex).toBe('0xA8')
    expect(extraDiv.primaryVa).toBe('0x6FC9A5E0')

    // Mid-frame extra-ts: TS inserts an extra 0x4C before matching 0x6D -> must attribute to 0x4C, not 0x6D.
    const midExtraDiv = classifyFirstPacketDivergence(
      {
        frame: 77,
        oracle: ['6d010000001000200001'],
        recording: ['4c000100000024000101050000000000', '6d010000001000200001'],
      },
      opcodeTable,
    )
    expect(midExtraDiv.kind).toBe('extra-ts')
    expect(midExtraDiv.packetIndex).toBe(0)
    expect(midExtraDiv.opcodeHex).toBe('0x4C')
    expect(midExtraDiv.primaryVa).toBe('0x6FCAD210')
    expect(midExtraDiv.oracleOpcodeHex).toBeNull()
    expect(midExtraDiv.oraclePacketHex).toBeNull()
    expect(midExtraDiv.recordingOpcodeHex).toBe('0x4C')
    expect(midExtraDiv.recordingPacketHex).toBe('4c000100000024000101050000000000')

    // Mid-frame cross-opcode missing-ts: DLL emits 0x9C before matching 0x11 -> must attribute to missing 0x9C.
    const midMissingCrossOp = classifyFirstPacketDivergence(
      {
        frame: 546,
        oracle: [
          '9c0018100d0000001020a000658c4ae244e28c8d0c840000',
          '1100010000009700',
        ],
        recording: ['1100010000009700'],
      },
      opcodeTable,
    )
    expect(midMissingCrossOp.kind).toBe('missing-ts')
    expect(midMissingCrossOp.packetIndex).toBe(0)
    expect(midMissingCrossOp.opcodeHex).toBe('0x9C')
    expect(midMissingCrossOp.primaryVa).toBe('0x6FCAD3D0')
    expect(midMissingCrossOp.oracleOpcodeHex).toBe('0x9C')
    expect(midMissingCrossOp.recordingOpcodeHex).toBeNull()
    expect(midMissingCrossOp.recordingPacketHex).toBeNull()

    // Mid-frame same-opcode missing-ts: DLL emits two 0xA9 packets and TS omitted the first -> missing-ts, not payload-mismatch.
    const midMissingSameOp = classifyFirstPacketDivergence(
      {
        frame: 547,
        oracle: ['a9010e00000002', 'a9010e0000000b'],
        recording: ['a9010e0000000b'],
      },
      opcodeTable,
    )
    expect(midMissingSameOp.kind).toBe('missing-ts')
    expect(midMissingSameOp.packetIndex).toBe(0)
    expect(midMissingSameOp.opcodeHex).toBe('0xA9')
    expect(midMissingSameOp.primaryVa).toBe('0x6FC9A5E0')
    expect(midMissingSameOp.oraclePacketHex).toBe('a9010e00000002')
    expect(midMissingSameOp.recordingOpcodeHex).toBeNull()
    expect(midMissingSameOp.recordingPacketHex).toBeNull()

    expect(() =>
      classifyFirstPacketDivergence(
        { frame: 5, oracle: ['6d01000000'], recording: ['6d01000000'] },
        opcodeTable,
      ),
    ).toThrow(/identical packet arrays/)
  })

  it('classifies unit-state divergences across t0/t1 and x/y, mode, classId, seed, count-mismatch, id-mismatch', () => {
    const xy = classifyUnitStateDivergence({
      frame: 20,
      kind: 't0',
      unitType: 0,
      oracle: ['1,1,2,5010,5020,111,222'],
      kernel: ['1,1,2,5011,5020,111,222'],
    })
    expect(xy.unitType).toBe('t0')
    expect(xy.fieldSignature).toBe('x/y')
    expect(xy.fields).toEqual(['x/y'])

    const multi = classifyUnitStateDivergence({
      frame: 55,
      kind: 't1',
      unitType: 1,
      oracle: ['10,5,1,100,200,11,22', '11,19,2,300,400,33,44'],
      kernel: ['10,5,1,100,200,11,22', '11,20,4,300,400,33,99'],
    })
    expect(multi.unitType).toBe('t1')
    expect(multi.fieldSignature).toBe('classId+mode+seed')
    expect(multi.differingUnitIds).toEqual([11])

    const countMismatch = classifyUnitStateDivergence({
      frame: 88,
      kind: 't1',
      unitType: 1,
      oracle: ['10,5,1,100,200,11,22', '12,19,1,102,202,55,66'],
      kernel: ['10,5,1,100,200,11,22'],
    })
    expect(countMismatch.fieldSignature).toBe('count-mismatch')
    expect(countMismatch.countMismatch).toBe(true)
    expect(countMismatch.oracleCount).toBe(2)
    expect(countMismatch.kernelCount).toBe(1)

    const idMismatch = classifyUnitStateDivergence({
      frame: 99,
      kind: 't1',
      unitType: 1,
      oracle: ['10,5,1,100,200,11,22'],
      kernel: ['11,5,1,100,200,11,22'],
    })
    expect(idMismatch.fieldSignature).toBe('id-mismatch')
  })

  it('extracts blocked VAs and normalizes VA-less blocked errors deterministically', () => {
    const withExplicitVa: PlayRecordingManifestEntry = {
      name: 'g2-blocked-a',
      frames: 0,
      inputs: 0,
      dllFramesCompared: 0,
      dllMatchingFrames: 0,
      dllFirstDivergence: null,
      dllFirstStateDivergence: null,
      outcome: 'blocked',
      cellId: 'g2-blocked-a',
      blockedFunction: '0x6fc81234',
      blockedError: 'Unported handler',
    }
    expect(extractBlockedVa(withExplicitVa)).toBe('0x6FC81234')

    const withInlineVa: PlayRecordingManifestEntry = {
      name: 'g2-blocked-b',
      frames: 0,
      inputs: 0,
      dllFramesCompared: 0,
      dllMatchingFrames: 0,
      dllFirstDivergence: null,
      dllFirstStateDivergence: null,
      outcome: 'blocked',
      cellId: 'g2-blocked-b',
      blockedError: 'RuntimeError: unimplemented callback at 0x6fd14560 in room 12',
    }
    expect(extractBlockedVa(withInlineVa)).toBe('0x6FD14560')

    // 9+ hex-digit literal must NOT partial-match an 8-digit VA prefix.
    const withOverlongHex: PlayRecordingManifestEntry = {
      name: 'g2-blocked-overlong',
      frames: 0,
      inputs: 0,
      dllFramesCompared: 0,
      dllMatchingFrames: 0,
      dllFirstDivergence: null,
      dllFirstStateDivergence: null,
      outcome: 'blocked',
      cellId: 'g2-blocked-overlong',
      blockedError: 'RuntimeError: corrupt 64-bit hash 0x6FC812345 in state',
    }
    expect(extractBlockedVa(withOverlongHex)).toBeNull()

    const errA = normalizeBlockedErrorClass(
      'RangeError: pathfinder exceeded 2500 frames in "/tmp/cell-1" at F99',
    )
    const errB = normalizeBlockedErrorClass(
      'RangeError: pathfinder exceeded 4000 frames in "/tmp/cell-2" at F120',
    )
    expect(errA).toBe(errB)
    expect(errA.startsWith('err:')).toBe(true)
  })

  it('ranks clusters by affectedCount DESC, blockedPriorityBoost DESC, earliestDivergenceFrame ASC, clusterKey ASC', () => {
    const mk = (
      clusterKey: string,
      kind: DivergenceCluster['kind'],
      affectedCount: number,
      earliestDivergenceFrame: number | null,
    ): DivergenceCluster => ({
      clusterKey,
      kind,
      affectedCount,
      exceptedCount: 0,
      unexceptedCount: affectedCount,
      blockedPriorityBoost: kind === 'blocked' ? 1 : 0,
      earliestDivergenceFrame,
      title: clusterKey,
      primaryVa: null,
      primarySymbol: null,
      constructorVas: [],
      earlyStatePrecursorCount: 0,
      earlyStatePrecursors: [],
      recordings: [],
    })

    const input = [
      mk('s2c:0x6D:missing-ts:0x6FCABFC0', 's2c', 2, 120),
      mk('state:t0:x/y', 'state', 1, 10),
      mk('s2c:0x0F:payload-mismatch:0x6FCEBA20', 's2c', 2, 15),
      mk('blocked:0x6FC81234', 'blocked', 2, null),
      mk('s2c:0x4C:extra-ts:0x6FCAD210', 's2c', 3, 500),
      mk('state:t1:mode', 'state', 1, 10),
    ]
    const ranked = [...input].sort(compareClustersForRanking)
    expect(ranked.map((c) => c.clusterKey)).toEqual([
      's2c:0x4C:extra-ts:0x6FCAD210',
      'blocked:0x6FC81234',
      's2c:0x0F:payload-mismatch:0x6FCEBA20',
      's2c:0x6D:missing-ts:0x6FCABFC0',
      'state:t0:x/y',
      'state:t1:mode',
    ])
  })

  it('parses CLI options and rejects invalid or conflicting flags loudly', () => {
    expect(parseClusterPlayDivergencesCli([])).toEqual({ json: false })
    expect(parseClusterPlayDivergencesCli(['--both', '--json'])).toEqual({
      both: true,
      json: true,
    })
    expect(parseClusterPlayDivergencesCli(['--dir', 'bot', '--group', 'G2'])).toEqual({
      dir: 'bot',
      group: 'G2',
      json: false,
    })
    expect(() => parseClusterPlayDivergencesCli(['--both', '--dir', 'manual'])).toThrow(
      /Cannot specify both --both and --dir/,
    )
    expect(() => parseClusterPlayDivergencesCli(['--group', 'G7'])).toThrow(/Invalid --group/)
    expect(() => parseClusterPlayDivergencesCli(['--group', 'A2G6'])).toThrow(/Invalid --group/)
    expect(() => parseClusterPlayDivergencesCli(['--bogus'])).toThrow(/Unknown option/)
    expect(() => parseClusterPlayDivergencesCli(['extra-positional'])).toThrow(/Unexpected positional/)
    // Multi-Act K8 groups (A2G1..A5G5, COW) are accepted cleanly.
    expect(parseClusterPlayDivergencesCli(['--dir', 'bot', '--group', 'A2G1'])).toEqual({
      dir: 'bot',
      group: 'A2G1',
      json: false,
    })
    expect(parseClusterPlayDivergencesCli(['--both', '--group', 'A5G5'])).toEqual({
      both: true,
      group: 'A5G5',
      json: false,
    })
    expect(parseClusterPlayDivergencesCli(['--both', '--group', 'COW'])).toEqual({
      both: true,
      group: 'COW',
      json: false,
    })
  })
})

describe('[#2058] end-to-end clustering on real repo manifests & hermetic mutated real fixtures', () => {
  it(
    'runs cleanly on live repo manual + bot manifests (strict zero-divergence on manual; structural invariants across both)',
    async () => {
      const report = await clusterPlayDivergences({ both: true })
      expect(report.mappingStrategy).toBe('kb-markdown-static-v1')
      expect(report.sources.length).toBe(2)

      const manualSource = report.sources.find((s) => s.mode === 'manual')
      const botSource = report.sources.find((s) => s.mode === 'bot')
      expect(manualSource).toBeDefined()
      expect(botSource).toBeDefined()
      expect(manualSource!.totalEntries).toBeGreaterThanOrEqual(13)
      expect(manualSource!.s2cDivergedCount).toBe(0)
      expect(manualSource!.stateOnlyDivergedCount).toBe(0)
      expect(manualSource!.blockedCount).toBe(0)
      expect(manualSource!.zeroDivergenceCount).toBe(manualSource!.filteredEntries)

      expect(report.totalRecordingsScanned).toBe(
        report.totalZeroDivergence + report.totalDivergedOrBlocked,
      )
      expect(report.totalDivergedOrBlocked).toBe(
        report.totalS2cDiverged + report.totalStateOnlyDiverged + report.totalBlocked,
      )
      const clusterMemberSum = report.clusters.reduce((acc, c) => acc + c.affectedCount, 0)
      expect(clusterMemberSum).toBe(report.totalDivergedOrBlocked)
      expect(report.clusterCount).toBe(report.clusters.length)

      const md = formatClusterReportMarkdown(report)
      expect(md).toContain('kb/network/d2gs-s2c-reachable-opcodes-113c.md')
      if (report.clusterCount === 0) {
        expect(md).toContain('No divergences or blocked cells found (0 clusters).')
      } else {
        expect(md).toContain('## Impact-Ranked Clusters')
      }
    },
    120_000,
  )

  it(
    'clusters all 3 classes, early unit-state precursor, real S2C opcodes (0x0F/0x6D/0x4C/0x28), impact ranking, and --group filtering',
    async () => {
      const tmpRoot = mkdtempSync(join(tmpdir(), 'd2w-cluster-play-'))
      try {
        const sampleBundlePath = join(PLAY_FIXTURES_ROOT, 'play-town-walk.d2play.json')
        const sampleTracePath = join(PLAY_FIXTURES_ROOT, 'play-town-walk.dll-trace.ndjson.gz')
        const sampleBundle = parsePlayRecordingBundle113c(
          JSON.parse(readFileSync(sampleBundlePath, 'utf8')),
        )
        const baseTraceText = gunzipSync(readFileSync(sampleTracePath)).toString('utf8')
        const framesCompared =
          sampleBundle.scenario.frames - PLAY_RECORDING_FIRST_LOCKSTEP_FRAME + 1

        // Verified frames in committed `play-town-walk.dll-trace.ndjson.gz`:
        //   F10/F12/F15/F18: s2c=[] (t0=1, t1=11)
        //   F24: s2c=['8a...', '67...', '67...']
        //   F59: s2c=['6d0600000064173d1380']
        const frameWith6d = 59
        const precursorFrame = 12

        const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
        expect(mapService.getDrlgBundleData()).not.toBeNull()
        const resolver = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))

        const writeFixture = (
          name: string,
          traceText: string,
          bundleOverride = sampleBundle,
        ): void => {
          writeFileSync(
            join(tmpRoot, `${name}.d2play.json`),
            JSON.stringify({ ...bundleOverride, name }),
          )
          writeFileSync(
            join(tmpRoot, `${name}.dll-trace.ndjson.gz`),
            gzipSync(Buffer.from(traceText, 'utf8')),
          )
        }

        const mutate6dPayload = (traceText: string, targetFrame: number): string =>
          mutateTraceFrame(traceText, targetFrame, (row) => {
            const s2c = [...((row.s2c as string[] | undefined) ?? [])]
            const idx = s2c.findIndex((h) => h.startsWith('6d'))
            if (idx < 0) throw new Error(`Expected 0x6D packet at F${targetFrame}`)
            const orig = s2c[idx]!
            const flippedByte = orig.slice(10, 12) === 'ff' ? 'fe' : 'ff'
            s2c[idx] = `${orig.slice(0, 10)}${flippedByte}${orig.slice(12)}`
            return { ...row, s2c }
          })

        // 0. Zero-divergence baseline cell (G1)
        writeFixture('g1-clean', baseTraceText)
        upsertPlayRecordingManifestEntry(tmpRoot, {
          name: 'g1-clean',
          frames: sampleBundle.scenario.frames,
          inputs: sampleBundle.scenario.inputs.length,
          dllFramesCompared: framesCompared,
          dllMatchingFrames: framesCompared,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          cellId: 'g1-clean',
          group: 'G1',
        })

        // 1A. S2C 0x6D payload-mismatch at F59 WITH earlier `t1` monster mode precursor at F12 (G1)
        const trace6dWithPrecursor = mutateTraceFrame(
          mutate6dPayload(baseTraceText, frameWith6d),
          precursorFrame,
          (row) => {
            const t1 = row.t1 as number[][]
            const mutatedT1 = t1.map((u, idx) =>
              idx === 0 ? [u[0]!, u[1]!, u[2]! + 1, u[3]!, u[4]!, u[5]!, u[6]!, ...u.slice(7)] : u,
            )
            return { ...row, t1: mutatedT1 }
          },
        )
        writeFixture('g1-pkt-6d-with-precursor', trace6dWithPrecursor)
        upsertPlayRecordingManifestEntry(tmpRoot, {
          name: 'g1-pkt-6d-with-precursor',
          frames: sampleBundle.scenario.frames,
          inputs: sampleBundle.scenario.inputs.length,
          dllFramesCompared: framesCompared,
          dllMatchingFrames: framesCompared - 1,
          dllFirstDivergence: frameWith6d,
          dllFirstStateDivergence: precursorFrame,
          outcome: 'diverged',
          cellId: 'g1-pkt-6d-with-precursor',
          group: 'G1',
        })

        // 1B. Second recording hitting the SAME S2C 0x6D payload-mismatch cluster without precursor (G2)
        const trace6dPlain = mutate6dPayload(baseTraceText, frameWith6d)
        writeFixture('g2-pkt-6d-plain', trace6dPlain)
        upsertPlayRecordingManifestEntry(tmpRoot, {
          name: 'g2-pkt-6d-plain',
          frames: sampleBundle.scenario.frames,
          inputs: sampleBundle.scenario.inputs.length,
          dllFramesCompared: framesCompared,
          dllMatchingFrames: framesCompared - 1,
          dllFirstDivergence: frameWith6d,
          dllFirstStateDivergence: null,
          outcome: 'diverged',
          cellId: 'g2-pkt-6d-plain',
          group: 'G2',
        })

        // 1C. S2C 0x0F missing-ts (DLL emits 0x0F PlayerMove at F15) (G1)
        const trace0fMissing = mutateTraceFrame(baseTraceText, 15, (row) => {
          const s2c = [
            ...((row.s2c as string[] | undefined) ?? []),
            '0f000100000001001000200000100020',
          ]
          return { ...row, s2c }
        })
        writeFixture('g1-pkt-0f-missing', trace0fMissing)
        upsertPlayRecordingManifestEntry(tmpRoot, {
          name: 'g1-pkt-0f-missing',
          frames: sampleBundle.scenario.frames,
          inputs: sampleBundle.scenario.inputs.length,
          dllFramesCompared: framesCompared,
          dllMatchingFrames: framesCompared - 1,
          dllFirstDivergence: 15,
          dllFirstStateDivergence: null,
          outcome: 'diverged',
          cellId: 'g1-pkt-0f-missing',
          group: 'G1',
        })

        // 1D. S2C 0x4C extra-ts (TS recording emits extra 0x4C at F18) (G1)
        const bundleExtra4c = {
          ...sampleBundle,
          d2cap: appendExtraS2cToD2cap(
            sampleBundle.d2cap,
            18,
            '4c000100000024000101050000000000',
          ),
        }
        writeFixture('g1-pkt-4c-extra', baseTraceText, bundleExtra4c)
        upsertPlayRecordingManifestEntry(tmpRoot, {
          name: 'g1-pkt-4c-extra',
          frames: sampleBundle.scenario.frames,
          inputs: sampleBundle.scenario.inputs.length,
          dllFramesCompared: framesCompared,
          dllMatchingFrames: framesCompared - 1,
          dllFirstDivergence: 18,
          dllFirstStateDivergence: null,
          outcome: 'diverged',
          cellId: 'g1-pkt-4c-extra',
          group: 'G1',
        })

        // 1E. S2C 0x28 opcode-mismatch (DLL emits 0x28 QuestInfo where TS emitted 0x67 at F24 pkt[1]) (G3)
        const trace28Mismatch = mutateTraceFrame(baseTraceText, 24, (row) => {
          const s2c = [...((row.s2c as string[] | undefined) ?? [])]
          const idx = s2c.findIndex((h) => h.startsWith('67'))
          if (idx < 0) throw new Error('Expected 0x67 packet at F24')
          s2c[idx] = `28${'00'.repeat(102)}`
          return { ...row, s2c }
        })
        writeFixture('g3-pkt-28-mismatch', trace28Mismatch)
        upsertPlayRecordingManifestEntry(tmpRoot, {
          name: 'g3-pkt-28-mismatch',
          frames: sampleBundle.scenario.frames,
          inputs: sampleBundle.scenario.inputs.length,
          dllFramesCompared: framesCompared,
          dllMatchingFrames: framesCompared - 1,
          dllFirstDivergence: 24,
          dllFirstStateDivergence: null,
          outcome: 'diverged',
          cellId: 'g3-pkt-28-mismatch',
          group: 'G3',
        })

        // 2. Unit-state-only divergence (`t0` `x/y` at F10, S2C lockstep intact) (G2)
        const traceStateOnly = mutateTraceFrame(baseTraceText, 10, (row) => {
          const t0 = row.t0 as number[][]
          const mutatedT0 = t0.map((u, idx) =>
            idx === 0 ? [u[0]!, u[1]!, u[2]!, u[3]!, u[4]! + 1, u[5]!, u[6]!, ...u.slice(7)] : u,
          )
          return { ...row, t0: mutatedT0 }
        })
        writeFixture('g2-state-t0-xy', traceStateOnly)
        upsertPlayRecordingManifestEntry(tmpRoot, {
          name: 'g2-state-t0-xy',
          frames: sampleBundle.scenario.frames,
          inputs: sampleBundle.scenario.inputs.length,
          dllFramesCompared: framesCompared,
          dllMatchingFrames: framesCompared,
          dllFirstDivergence: null,
          dllFirstStateDivergence: 10,
          outcome: 'diverged',
          cellId: 'g2-state-t0-xy',
          group: 'G2',
        })

        // 3A & 3B. Two blocked cells hitting the SAME D2Game.dll VA (`0x6FC81234`) (G2)
        // Tied at count=2 with `0x6D`, so blockedPriorityBoost=1 MUST rank this cluster #1!
        for (const name of ['g2-blocked-va-1', 'g2-blocked-va-2']) {
          upsertPlayRecordingManifestEntry(tmpRoot, {
            name,
            frames: 0,
            inputs: 0,
            dllFramesCompared: 0,
            dllMatchingFrames: 0,
            dllFirstDivergence: null,
            dllFirstStateDivergence: null,
            outcome: 'blocked',
            cellId: name,
            group: 'G2',
            blockedFunction: '0x6FC81234',
            blockedError: `Unported quest callback 0x6FC81234 in ${name}`,
          })
        }

        // 3C. Blocked cell without a DLL VA (normalized error class) (G3)
        upsertPlayRecordingManifestEntry(tmpRoot, {
          name: 'g3-blocked-no-va',
          frames: 0,
          inputs: 0,
          dllFramesCompared: 0,
          dllMatchingFrames: 0,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'blocked',
          cellId: 'g3-blocked-no-va',
          group: 'G3',
          blockedError: 'RangeError: bot navigation timed out after 3000 frames',
        })

        const report = await clusterPlayDivergences({
          dir: tmpRoot,
          kbPath: DEFAULT_S2C_OPCODES_KB_PATH,
          resolveAreaBootstrap: resolver,
        })

        expect(report.totalRecordingsScanned).toBe(10)
        expect(report.totalZeroDivergence).toBe(1)
        expect(report.totalS2cDiverged).toBe(5)
        expect(report.totalStateOnlyDiverged).toBe(1)
        expect(report.totalBlocked).toBe(3)
        expect(report.clusterCount).toBe(7)

        // Exact impact-ranked cluster key order:
        //   #1: blocked:0x6FC81234 (count=2, boost=1)
        //   #2: s2c:0x6D:payload-mismatch:0x6FCABFC0 (count=2, boost=0, F59)
        //   #3: blocked:err:... (count=1, boost=1)
        //   #4: state:t0:x/y (count=1, boost=0, F10)
        //   #5: s2c:0x0F:missing-ts:0x6FCEBA20 (count=1, boost=0, F15)
        //   #6: s2c:0x4C:extra-ts:0x6FCAD210 (count=1, boost=0, F18)
        //   #7: s2c:0x28:opcode-mismatch:0x6FC54C00 (count=1, boost=0, F24)
        const keys = report.clusters.map((c) => c.clusterKey)
        expect(keys[0]).toBe('blocked:0x6FC81234')
        expect(keys[1]).toBe('s2c:0x6D:payload-mismatch:0x6FCABFC0')
        expect(keys[2]!.startsWith('blocked:err:')).toBe(true)
        expect(keys[3]).toBe('state:t0:x/y')
        expect(keys[4]).toBe('s2c:0x0F:missing-ts:0x6FCEBA20')
        expect(keys[5]).toBe('s2c:0x4C:extra-ts:0x6FCAD210')
        expect(keys[6]).toBe('s2c:0x28:opcode-mismatch:0x6FC54C00')

        // Verify early unit-state precursor annotation (`t1` `mode` at F12) on the 0x6D cluster & member!
        const cluster6d = report.clusters[1]!
        expect(cluster6d.affectedCount).toBe(2)
        expect(cluster6d.primarySymbol).toBe('D2GAME_PACKET_SendUnitStop')
        expect(cluster6d.constructorVas).toEqual(['0x6FCABFC0'])
        expect(cluster6d.earlyStatePrecursorCount).toBe(1)
        expect(cluster6d.earlyStatePrecursors).toEqual([
          {
            signature: 'state:t1:mode',
            count: 1,
            earliestFrame: precursorFrame,
          },
        ])
        const withPrecursorMember = cluster6d.recordings.find(
          (r) => r.name === 'g1-pkt-6d-with-precursor',
        )!
        expect(withPrecursorMember.earlyStatePrecursor).toBeDefined()
        expect(withPrecursorMember.earlyStatePrecursor!.reproducedOnCurrentKernel).toBe(true)
        expect(withPrecursorMember.earlyStatePrecursor!.frame).toBe(precursorFrame)
        expect(withPrecursorMember.earlyStatePrecursor!.unitType).toBe('t1')
        expect(withPrecursorMember.earlyStatePrecursor!.fieldSignature).toBe('mode')
        expect(withPrecursorMember.packetDetail!.firstDifferingByteOffset).toBe(5)

        // Verify 0x28 opcode-mismatch details (F24 pkt[1]: DLL 0x28 vs TS 0x67).
        const cluster28 = report.clusters[6]!
        expect(cluster28.primaryVa).toBe('0x6FC54C00')
        expect(cluster28.constructorVas).toEqual(['0x6FC54C00', '0x6FCAAD40'])
        expect(cluster28.recordings[0]!.packetDetail!.packetIndex).toBe(1)
        expect(cluster28.recordings[0]!.packetDetail!.oracleOpcodeHex).toBe('0x28')
        expect(cluster28.recordings[0]!.packetDetail!.recordingOpcodeHex).toBe('0x67')

        // Verify `--group G2` filter scopes cleanly to G2 entries only!
        const g2Report = await clusterPlayDivergences({
          dir: tmpRoot,
          group: 'G2',
          resolveAreaBootstrap: resolver,
        })
        expect(g2Report.groupFilter).toBe('G2')
        expect(g2Report.totalRecordingsScanned).toBe(4)
        expect(g2Report.clusters.map((c) => c.clusterKey)).toEqual([
          'blocked:0x6FC81234',
          'state:t0:x/y',
          's2c:0x6D:payload-mismatch:0x6FCABFC0',
        ])

        // Verify Markdown & JSON formatting contain key diagnostics.
        const md = formatClusterReportMarkdown(report)
        expect(md).toContain('blocked:0x6FC81234')
        expect(md).toContain('s2c:0x6D:payload-mismatch:0x6FCABFC0')
        expect(md).toContain('s2c:0x0F:missing-ts:0x6FCEBA20')
        expect(md).toContain('s2c:0x4C:extra-ts:0x6FCAD210')
        expect(md).toContain('s2c:0x28:opcode-mismatch:0x6FC54C00')
        expect(md).toContain('early state precursor')
        expect(md).toContain('state:t1:mode')
        expect(md).toContain('state:t0:x/y')
        expect(md).toContain('0x6FC54C00')
        expect(() => JSON.parse(JSON.stringify(report))).not.toThrow()

        // Verify cross-manifest clustering (`dirs: [tmpRoot, secondDir]`) merges identical root
        // causes across manual + bot manifests into a single cluster.
        const secondDir = mkdtempSync(join(tmpdir(), 'd2w-cluster-second-'))
        try {
          writeFileSync(
            join(secondDir, 'manual-pkt-0f.d2play.json'),
            JSON.stringify({ ...sampleBundle, name: 'manual-pkt-0f' }),
          )
          writeFileSync(
            join(secondDir, 'manual-pkt-0f.dll-trace.ndjson.gz'),
            gzipSync(Buffer.from(trace0fMissing, 'utf8')),
          )
          upsertPlayRecordingManifestEntry(secondDir, {
            name: 'manual-pkt-0f',
            issue: 2058,
            frames: sampleBundle.scenario.frames,
            inputs: sampleBundle.scenario.inputs.length,
            dllFramesCompared: framesCompared,
            dllMatchingFrames: framesCompared - 1,
            dllFirstDivergence: 15,
            dllFirstStateDivergence: 8, // historical/resolved precursor (not mutated in trace)
          })
          const combined = await clusterPlayDivergences({
            dirs: [tmpRoot, secondDir],
            resolveAreaBootstrap: resolver,
          })
          expect(combined.sources.length).toBe(2)
          const merged0f = combined.clusters.find(
            (c) => c.clusterKey === 's2c:0x0F:missing-ts:0x6FCEBA20',
          )!
          expect(merged0f.affectedCount).toBe(2)
          expect(merged0f.recordings.map((r) => r.name).sort()).toEqual([
            'g1-pkt-0f-missing',
            'manual-pkt-0f',
          ])
          const historicalMember = merged0f.recordings.find((r) => r.name === 'manual-pkt-0f')!
          expect(historicalMember.earlyStatePrecursor).toBeDefined()
          expect(historicalMember.earlyStatePrecursor!.reproducedOnCurrentKernel).toBe(false)
          expect(historicalMember.earlyStatePrecursor!.frame).toBe(8)
          expect(historicalMember.earlyStatePrecursor!.fieldSignature).toBe(
            'unreproduced-on-current-kernel',
          )
        } finally {
          rmSync(secondDir, { recursive: true, force: true })
        }

        // Negative controls: stale manifests claiming packet or state divergence on clean trace fail loudly.
        const staleDir = mkdtempSync(join(tmpdir(), 'd2w-cluster-stale-'))
        try {
          writeFileSync(
            join(staleDir, 'stale-cell.d2play.json'),
            JSON.stringify({ ...sampleBundle, name: 'stale-cell' }),
          )
          copyFileSync(sampleTracePath, join(staleDir, 'stale-cell.dll-trace.ndjson.gz'))
          upsertPlayRecordingManifestEntry(staleDir, {
            name: 'stale-cell',
            frames: sampleBundle.scenario.frames,
            inputs: sampleBundle.scenario.inputs.length,
            dllFramesCompared: framesCompared,
            dllMatchingFrames: framesCompared - 1,
            dllFirstDivergence: 10,
            dllFirstStateDivergence: null,
            outcome: 'diverged',
            cellId: 'stale-cell',
            group: 'G1',
          })
          await expect(
            clusterPlayDivergences({ dir: staleDir, resolveAreaBootstrap: resolver }),
          ).rejects.toThrow(/Stale manifest entry/)

          upsertPlayRecordingManifestEntry(staleDir, {
            name: 'stale-cell',
            frames: sampleBundle.scenario.frames,
            inputs: sampleBundle.scenario.inputs.length,
            dllFramesCompared: framesCompared,
            dllMatchingFrames: framesCompared,
            dllFirstDivergence: null,
            dllFirstStateDivergence: 10,
            outcome: 'diverged',
            cellId: 'stale-cell',
            group: 'G1',
          })
          await expect(
            clusterPlayDivergences({ dir: staleDir, resolveAreaBootstrap: resolver }),
          ).rejects.toThrow(/Stale manifest entry/)
        } finally {
          rmSync(staleDir, { recursive: true, force: true })
        }
      } finally {
        rmSync(tmpRoot, { recursive: true, force: true })
      }
    },
    120_000,
  )
})
