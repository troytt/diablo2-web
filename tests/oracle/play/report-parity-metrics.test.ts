import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_NODE_MPQ_DIR,
  getSharedMountedArchives,
} from '../../../src/baker/mpq-archive-source.ts'
import { numberCell, parseTable, textCell } from '../../../src/common/items/tables.ts'

import {
  DEFAULT_ACT1_CATALOG_PATH,
  loadAndValidateAct1Catalog,
  type Act1CatalogDocument,
} from '../../../tools/oracle/act1-catalog-schema.ts'
import {
  ActCatalogValidationError,
  CATALOG_FILENAMES_BY_SCOPE,
  type ActCatalogDocument,
} from '../../../tools/oracle/act-catalog-schema.ts'
import { extractAllNormalCatalogData } from '../../../tools/oracle/extract-act-catalog-data.ts'
import { extractAct1CatalogData } from '../../../tools/oracle/extract-act1-catalog-data.ts'
import {
  writePlayRecordingManifestAtomic,
  type PlayRecordingManifest,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  ALL_PLAYER_CHAR_CLASS_IDS_113C,
  DEFAULT_COVERAGE_DOC_PATH,
  DEPRECATED_MONAI_IDS_113C,
  DEPRECATED_NON_NPC_MONSTER_CLASS_IDS_113C,
  DEPRECATED_NON_NPC_MONSTER_GROUPS_113C,
  DEPRECATED_NPC_MONSTER_CLASS_IDS_113C,
  DIFFICULTY_DEPTH_DEFERRED_FLOORS_113C,
  DIFFICULTY_DEPTH_FLOORS_113C,
  DLL_COVERAGE_FLOOR_EXECUTED,
  DLL_COVERAGE_FLOOR_PCT,
  EXCLUDED_C2S_OPCODES_113C,
  EXCLUDED_C2S_OPCODE_GROUPS_113C,
  EXCLUDED_S2C_F3_OPCODES_113C,
  EXCLUDED_S2C_F3_OPCODE_GROUPS_113C,
  FUNCTIONAL_C2S_OPCODES_113C,
  GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C,
  K7_METRICS_END_MARKER,
  K7_METRICS_START_MARKER,
  LONG_RECORDING_MIN_FRAMES_113C,
  MULTIPLAYER_ONLY_C2S_OPCODES_113C,
  MULTIPLAYER_ONLY_S2C_OPCODES_113C,
  QUEST_CHAIN_DEFINITIONS,
  REACHABLE_EXPANSION_MONAI_IDS,
  REACHABLE_EXPANSION_SUMMON_CLASS_IDS,
  REACHABLE_S2C_OPCODES_113C,
  REQUIRED_MULTIPLAYER_GOLDEN_RECORDING_NAMES_113C,
  applyK7MetricsSectionToMarkdown,
  assertDllCoverageFloor,
  checkCoverageDocSync,
  checkDifficultyDepthGate,
  checkK7BaselineInvariants,
  computeBotCatalogProgress,
  computeDifficultyPlayersCoverage,
  computeParityMetrics,
  evaluateDifficultyDepthGate,
  evaluateMilestoneOnTrace,
  extractCatalogQuestChains,
  extractTraceEvidence,
  isPreCompletedInInitialSave,
  loadDefaultSiblingActCatalogs,
  parseC2S3CSelectSkillHex,
  parseS2C03LoadActHex,
  parseS2C23AssignSkillHex,
  parseS2C28QuestInfoHex,
  parseS2C29GameQuestLogHex,
  parseS2C50QuestItemStateHex,
  parseS2C52QuestHistoryHex,
  parseS2C5DQuestStatusHex,
  parseS2C61CanGoToActHex,
  parseS2C89SpecialQuestEventHex,
  readScenarioUnreachedSpReachableCount,
  renderCoverageMarkdownSection,
  runReportParityMetricsCli,
  type DifficultyDepthDeferredFloor,
  type DifficultyDepthFloorConfig,
  type DllFunctionCoverageTier,
  type ParityMetricsReport,
  type PlayerCharClassId113c,
} from '../../../tools/oracle/report-parity-metrics.ts'

const extracted = extractAct1CatalogData()
const catalog = loadAndValidateAct1Catalog(DEFAULT_ACT1_CATALOG_PATH, { extractedData: extracted })

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

// ============================================================================
// Synthetic 1.13c Wire Packet & Trace Builders
// ============================================================================

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

function writeU16LE(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff
  buf[off + 1] = (val >>> 8) & 0xff
}

function writeU32LE(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff
  buf[off + 1] = (val >>> 8) & 0xff
  buf[off + 2] = (val >>> 16) & 0xff
  buf[off + 3] = (val >>> 24) & 0xff
}

function buildC2S3CHex(hand: 'left' | 'right', skillId: number, itemGuid = 0xffffffff): string {
  const buf = new Uint8Array(9)
  buf[0] = 0x3c
  const raw = ((skillId & 0x7fffffff) | (hand === 'left' ? 0x80000000 : 0)) >>> 0
  writeU32LE(buf, 1, raw)
  writeU32LE(buf, 5, itemGuid >>> 0)
  return bytesToHex(buf)
}

function buildS2C23Hex(hand: 'left' | 'right', skillId: number, unitType = 0, unitId = 1): string {
  const buf = new Uint8Array(13)
  buf[0] = 0x23
  buf[1] = unitType & 0xff
  writeU32LE(buf, 2, unitId)
  buf[6] = hand === 'left' ? 1 : 0
  writeU16LE(buf, 7, skillId)
  writeU32LE(buf, 9, 0xffffffff)
  return bytesToHex(buf)
}

function buildS2C28Hex(wordsByIndex: Readonly<Record<number, number>>): string {
  const buf = new Uint8Array(103)
  buf[0] = 0x28
  buf[1] = 0x06
  for (const key of Object.keys(wordsByIndex)) {
    const idx = Number.parseInt(key, 10)
    const val = wordsByIndex[idx]!
    writeU16LE(buf, 7 + idx * 2, val)
  }
  return bytesToHex(buf)
}

function buildS2C29Hex(wordsByIndex: Readonly<Record<number, number>>): string {
  const buf = new Uint8Array(97)
  buf[0] = 0x29
  for (const key of Object.keys(wordsByIndex)) {
    const idx = Number.parseInt(key, 10)
    const val = wordsByIndex[idx]!
    writeU16LE(buf, 1 + idx * 2, val)
  }
  return bytesToHex(buf)
}

function buildS2C5DHex(questId: number, alertFlags: number, filterStatus: number, extra: number): string {
  const buf = new Uint8Array(6)
  buf[0] = 0x5d
  buf[1] = questId & 0xff
  buf[2] = alertFlags & 0xff
  buf[3] = filterStatus & 0xff
  writeU16LE(buf, 4, extra & 0xffff)
  return bytesToHex(buf)
}

function buildS2C50Hex(questId: number, words: readonly number[] = []): string {
  const buf = new Uint8Array(15)
  buf[0] = 0x50
  writeU16LE(buf, 1, questId)
  for (let i = 0; i < Math.min(6, words.length); i++) {
    writeU16LE(buf, 3 + i * 2, words[i]!)
  }
  return bytesToHex(buf)
}

function buildS2C52Hex(statusBySeqId: Readonly<Record<number, number>>): string {
  const buf = new Uint8Array(42)
  buf[0] = 0x52
  for (const key of Object.keys(statusBySeqId)) {
    const seqId = Number.parseInt(key, 10)
    buf[1 + seqId] = statusBySeqId[seqId]! & 0xff
  }
  return bytesToHex(buf)
}

function buildS2C61Hex(act: number): string {
  return bytesToHex(new Uint8Array([0x61, act & 0xff]))
}

function buildS2C89Hex(specialEventId: number): string {
  return bytesToHex(new Uint8Array([0x89, specialEventId & 0xff]))
}

function buildS2C03Hex(act: number, areaId: number, mapSeed = 12345, objectSeed = 67890): string {
  const buf = new Uint8Array(12)
  buf[0] = 0x03
  buf[1] = act & 0xff
  writeU32LE(buf, 2, mapSeed)
  writeU16LE(buf, 6, areaId)
  writeU32LE(buf, 8, objectSeed)
  return bytesToHex(buf)
}

interface SyntheticFrame {
  readonly frame: number
  readonly playerAreaId?: number
  readonly playerClassIds?: readonly number[]
  readonly playerRows?: readonly (readonly number[])[]
  readonly monsterClassIds?: readonly number[]
  readonly inputs?: readonly (readonly [number, string])[]
  readonly s2cPre?: readonly string[]
  readonly s2c?: readonly string[]
  readonly s2cPost?: readonly string[]
  readonly s2cPreByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cPostByClient?: Readonly<Record<string, readonly string[]>>
}

interface SyntheticTraceOptions {
  readonly clients?: number
}

function buildTraceNdjson(
  frames: readonly SyntheticFrame[],
  options?: SyntheticTraceOptions,
): string {
  const header: Record<string, unknown> = {
    schema: 'd2oracle/1',
    source: 'oracle',
    initSeed: 12345,
    s2c: true,
  }
  if (options?.clients !== undefined) {
    header.clients = options.clients
  }
  const lines: string[] = [JSON.stringify(header)]
  for (const fr of frames) {
    const t0 =
      fr.playerRows !== undefined
        ? fr.playerRows
        : fr.playerAreaId !== undefined
          ? (fr.playerClassIds ?? [1]).map((cls, idx) => [
              1 + idx,
              cls,
              5,
              5000 + idx,
              4500,
              111 + idx,
              222,
              fr.playerAreaId!,
            ])
          : []
    const t1 = (fr.monsterClassIds ?? []).map((cls, idx) => [
      10 + idx,
      cls,
      1,
      5010 + idx,
      4510,
      333 + idx,
      444,
      fr.playerAreaId ?? 1,
    ])
    const row: Record<string, unknown> = {
      frame: fr.frame,
      t0,
      t1,
      t3: [],
      t4: [],
      gs: [1, 2],
      st: [],
      ...(fr.s2cPre !== undefined && fr.s2cPre.length > 0 ? { s2cPre: fr.s2cPre } : {}),
      s2c: fr.s2c ?? [],
      ...(fr.s2cPost !== undefined && fr.s2cPost.length > 0 ? { s2cPost: fr.s2cPost } : {}),
      ...(fr.s2cPreByClient !== undefined ? { s2cPreByClient: fr.s2cPreByClient } : {}),
      ...(fr.s2cByClient !== undefined ? { s2cByClient: fr.s2cByClient } : {}),
      ...(fr.s2cPostByClient !== undefined ? { s2cPostByClient: fr.s2cPostByClient } : {}),
    }
    if (fr.inputs !== undefined && fr.inputs.length > 0) {
      row.in = fr.inputs
    }
    lines.push(JSON.stringify(row))
  }
  return `${lines.join('\n')}\n`
}

function writeGzippedTrace(
  dir: string,
  name: string,
  frames: readonly SyntheticFrame[],
  options?: SyntheticTraceOptions,
): void {
  const ndjson = buildTraceNdjson(frames, options)
  writeFileSync(join(dir, `${name}.dll-trace.ndjson.gz`), gzipSync(Buffer.from(ndjson, 'utf8')))
}

function makePassingDllCoverage(executed = DLL_COVERAGE_FLOOR_EXECUTED): DllFunctionCoverageTier {
  const d2CommonExecuted = 1322
  const d2CommonTotal = 1479
  const d2GameTotal = 3331
  const d2GameExecuted = executed - d2CommonExecuted
  const combinedTotal = d2CommonTotal + d2GameTotal
  const combinedPct = Math.round((executed * 10000) / combinedTotal) / 100
  return {
    d2CommonExecuted,
    d2CommonTotal,
    d2CommonPct: Math.round((d2CommonExecuted * 10000) / d2CommonTotal) / 100,
    d2CommonRegisteredUnreached: d2CommonTotal - d2CommonExecuted,
    d2GameExecuted,
    d2GameTotal,
    d2GamePct: Math.round((d2GameExecuted * 10000) / d2GameTotal) / 100,
    d2GameRegisteredUnreached: d2GameTotal - d2GameExecuted,
    combinedExecuted: executed,
    combinedTotal,
    combinedPct,
    floorExecuted: DLL_COVERAGE_FLOOR_EXECUTED,
    floorPct: DLL_COVERAGE_FLOOR_PCT,
    floorPassed: executed >= DLL_COVERAGE_FLOOR_EXECUTED && combinedPct >= DLL_COVERAGE_FLOOR_PCT,
  }
}

// ============================================================================
// 1. Wire Packet & Trace Evidence Parsing
// ============================================================================

describe('Wire Packet & DLL Trace Parsing (extractTraceEvidence)', () => {
  it('decodes C2S 0x3C bit-31 hand mask and all S2C quest/skill packet formats accurately', () => {
    const leftFireBall = parseC2S3CSelectSkillHex(buildC2S3CHex('left', 47))
    expect(leftFireBall).toEqual({ hand: 'left', skillId: 47, itemGuid: 0xffffffff })

    const rightChainLtng = parseC2S3CSelectSkillHex(buildC2S3CHex('right', 53, 0x1234))
    expect(rightChainLtng).toEqual({ hand: 'right', skillId: 53, itemGuid: 0x1234 })
    expect(parseC2S3CSelectSkillHex('3c0102')).toBeNull()

    const assign = parseS2C23AssignSkillHex(buildS2C23Hex('left', 36, 0, 1))
    expect(assign).toEqual({
      unitType: 0,
      unitId: 1,
      hand: 'left',
      skillId: 36,
      itemId: 0xffffffff,
    })

    const p28 = parseS2C28QuestInfoHex(buildS2C28Hex({ 1: 0x2001, 41: 0x2002 }), 50)
    expect(p28).not.toBeNull()
    expect(p28!.words[1]).toBe(0x2001)
    expect(p28!.words[41]).toBe(0x2002)
    expect(p28!.words[2]).toBe(0)

    const p29 = parseS2C29GameQuestLogHex(buildS2C29Hex({ 4: 0x0018 }), 51)
    expect(p29).not.toBeNull()
    expect(p29!.words[4]).toBe(0x0018)

    const p5d = parseS2C5DQuestStatusHex(buildS2C5DHex(1, 0, 2, -5), 52)
    expect(p5d).toEqual({ frame: 52, questId: 1, alertFlags: 0, filterStatus: 2, extra: -5 })

    const p50 = parseS2C50QuestItemStateHex(buildS2C50Hex(4, [2, 0, 4, 1, 3]), 53)
    expect(p50).toEqual({ frame: 53, questId: 4, words: [2, 0, 4, 1, 3, 0] })

    const p52 = parseS2C52QuestHistoryHex(buildS2C52Hex({ 4: 3, 1: 2 }), 54)
    expect(p52!.statusBytes[4]).toBe(3)
    expect(p52!.statusBytes[1]).toBe(2)

    expect(parseS2C61CanGoToActHex(buildS2C61Hex(2), 55)).toEqual({ frame: 55, act: 2 })
    expect(parseS2C89SpecialQuestEventHex(buildS2C89Hex(1), 56)).toEqual({
      frame: 56,
      specialEventId: 1,
    })
    expect(parseS2C03LoadActHex(buildS2C03Hex(1, 40, 12345, 999), 57)).toEqual({
      frame: 57,
      act: 1,
      mapSeed: 12345,
      areaId: 40,
      objectSeed: 999,
    })
  })

  it('ignores F1/F2 rows, enforces rc===0 on C2S inputs, skips 0x0B noop, and tracks left/right casts', () => {
    const ndjson = buildTraceNdjson([
      // F2 join artifacts MUST be ignored
      {
        frame: 2,
        playerAreaId: 30,
        monsterClassIds: [156],
        inputs: [[0, buildC2S3CHex('right', 64)]],
        s2c: [buildS2C28Hex({ 1: 0x2001 })],
      },
      // F3: rejected 0x3C (rc=3) must NOT count; accepted left/right 0x3C MUST count
      {
        frame: 3,
        playerAreaId: 2,
        monsterClassIds: [5, 148],
        inputs: [
          [3, buildC2S3CHex('right', 59)],
          [0, buildC2S3CHex('left', 47)],
          [0, buildC2S3CHex('right', 53)],
          // 0x0B is 1-byte noop, NOT a skill cast
          [0, '0b'],
          // Unattributed cast? No, both hands just set above
          [0, '0500100020'], // LeftSkillOnLocation -> 47
          [3, '0c00100020'], // Rejected cast -> must NOT count
          [0, '11010000000a000000'], // RepeatShiftRightSkillOnUnit -> 53
        ],
      },
      // F4: S2C 0x23 updates right hand to skill 64 (weapon swap), then F5 casts it
      {
        frame: 4,
        playerAreaId: 2,
        monsterClassIds: [5],
        s2c: [buildS2C23Hex('right', 64)],
      },
      {
        frame: 5,
        playerAreaId: 8,
        monsterClassIds: [19],
        inputs: [[0, '0c10203040']], // RightSkillOnLocation -> 64 (via S2C 0x23)
      },
    ])

    const ev = extractTraceEvidence(ndjson, 'unit-test-trace')
    expect(ev.framesScanned).toBe(3)
    expect(ev.levelIds).toEqual([2, 8]) // F2 level 30 excluded
    expect(ev.rawMonsterClassIds).toEqual([5, 19, 148]) // F2 Andariel 156 excluded
    expect(ev.selectedSkillIds).toEqual([47, 53]) // F2 64 & rc=3 59 excluded; S2C 0x23 doesn't inflate 0x3C selected
    expect(ev.castSkillIds).toEqual([47, 53, 64]) // 0x05->47, 0x11->53, post-0x23 0x0C->64
    expect(ev.totalSelectSkillPackets).toBe(2)
    expect(ev.totalCastSkillPackets).toBe(3)
    expect(ev.unattributedCastPackets).toBe(0)
    expect(ev.quest.questWords28.length).toBe(0) // F2 0x28 excluded
  })

  it('records unattributed casts honestly when no prior 0x3C, 0x23, or .d2s hand skill exists', () => {
    const ndjson = buildTraceNdjson([
      {
        frame: 3,
        playerAreaId: 2,
        inputs: [[0, '06010000000a000000']],
      },
    ])
    const ev = extractTraceEvidence(ndjson, 'unattr-trace')
    expect(ev.castSkillIds).toEqual([])
    expect(ev.totalCastSkillPackets).toBe(1)
    expect(ev.unattributedCastPackets).toBe(1)
  })
})

// ============================================================================
// 2. Strict NPC Exclusion, Diverged/Blocked Exclusion & Anti-Name-Spoofing
// ============================================================================

describe('Parity Metrics Aggregation Gates (NPC, Diverged/Blocked, Anti-Spoofing)', () => {
  it('strictly excludes npc===1 monsters, L39 Cow Level, diverged traces, blocked entries, and recording-name spoofing', () => {
    const manualDir = makeTempDir('k7-metrics-manual-')
    const botDir = makeTempDir('k7-metrics-bot-')

    const manualManifest: PlayRecordingManifest = {
      recordings: [
        {
          name: 'manual-spoof-a1q6-andariel-l37',
          issue: 9001,
          frames: 10,
          inputs: 2,
          dllFramesCompared: 8,
          dllMatchingFrames: 8,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
        },
      ],
    }
    writePlayRecordingManifestAtomic(manualDir, manualManifest)
    // Despite the filename claiming A1Q6/Andariel/L37, trace only visits L1, L2, L39 (excluded),
    // L40 (Act 2 global only), town NPCs (147,148,150,152,154,155), zombie1 (5), and claygolem (289).
    writeGzippedTrace(manualDir, 'manual-spoof-a1q6-andariel-l37', [
      {
        frame: 3,
        playerAreaId: 1,
        monsterClassIds: [147, 148, 150, 152, 154, 155],
        inputs: [[0, buildC2S3CHex('right', 47)]],
      },
      {
        frame: 4,
        playerAreaId: 2,
        monsterClassIds: [5, 289],
        inputs: [[0, '0c00010002']],
      },
      {
        frame: 5,
        playerAreaId: 39, // Moo Moo Farm — MUST NOT count in Act 1 Normal / 38
        monsterClassIds: [391], // hellbovine — NOT in Act 1 / 56 or preset bosses / 5
      },
    ])

    const botManifest: PlayRecordingManifest = {
      recordings: [
        // 1. Verified zero-divergence bot recording
        {
          name: 'g1-town-and-blood-moor',
          cellId: 'g1-town-and-blood-moor',
          group: 'G1',
          frames: 10,
          inputs: 3,
          dllFramesCompared: 8,
          dllMatchingFrames: 8,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
        },
        // 2. S2C-diverged bot recording (contains L37 + Andariel 156 -> MUST BE EXCLUDED!)
        {
          name: 'g6-a1q6-andariel-and-act2',
          cellId: 'g6-a1q6-andariel-and-act2',
          group: 'G6',
          frames: 10,
          inputs: 5,
          dllFramesCompared: 8,
          dllMatchingFrames: 5,
          dllFirstDivergence: 8,
          dllFirstStateDivergence: null,
          outcome: 'diverged',
        },
        // 3. Unit-state-ONLY diverged bot recording (S2C frames matched 8/8, state diverged F6 -> MUST BE EXCLUDED!)
        {
          name: 'g2-a1q2-blood-raven',
          cellId: 'g2-a1q2-blood-raven',
          group: 'G2',
          frames: 10,
          inputs: 4,
          dllFramesCompared: 8,
          dllMatchingFrames: 8,
          dllFirstDivergence: null,
          dllFirstStateDivergence: 6,
          outcome: 'diverged',
        },
        // 4. Blocked bot recording (no trace file on disk)
        {
          name: 'g5-a1q5-tools-of-the-trade',
          cellId: 'g5-a1q5-tools-of-the-trade',
          group: 'G5',
          frames: 0,
          inputs: 0,
          dllFramesCompared: 0,
          dllMatchingFrames: 0,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'blocked',
          blockedFunction: '0x6FC87210',
          blockedError: 'Synthetic unported path',
        },
      ],
    }
    writePlayRecordingManifestAtomic(botDir, botManifest)

    writeGzippedTrace(botDir, 'g1-town-and-blood-moor', [
      {
        frame: 3,
        playerAreaId: 2,
        monsterClassIds: [19, 63, 148],
        inputs: [
          [0, buildC2S3CHex('right', 53)],
          [0, '0c11223344'],
        ],
      },
    ])
    writeGzippedTrace(botDir, 'g6-a1q6-andariel-and-act2', [
      {
        frame: 3,
        playerAreaId: 37,
        monsterClassIds: [156],
        s2c: [buildS2C28Hex({ 6: 0x0000 })],
      },
      {
        frame: 6,
        playerAreaId: 37,
        monsterClassIds: [156],
        s2c: [buildS2C28Hex({ 6: 0x2002 })],
      },
    ])
    writeGzippedTrace(botDir, 'g2-a1q2-blood-raven', [
      {
        frame: 3,
        playerAreaId: 17,
        monsterClassIds: [267],
        s2c: [buildS2C28Hex({ 2: 0x0000 })],
      },
      {
        frame: 5,
        playerAreaId: 17,
        monsterClassIds: [267],
        s2c: [buildS2C28Hex({ 2: 0x2002 })],
      },
    ])

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })

    // Tier 1 checks
    expect(report.tier1.manual.zeroDivergenceCount).toBe(1)
    expect(report.tier1.manual.framesCompared).toBe(8)
    expect(report.tier1.manual.matchingFrames).toBe(8)
    expect(report.tier1.bot.totalRecordings).toBe(4)
    expect(report.tier1.bot.zeroDivergenceCount).toBe(1)
    expect(report.tier1.bot.divergedCount).toBe(2)
    expect(report.tier1.bot.blockedCount).toBe(1)
    expect(report.tier1.bot.recordingZeroDivergencePct).toBe(25)
    // Non-blocked bot recordings: 8 + 8 + 8 = 24 compared, 8 + 5 + 8 = 21 matching
    expect(report.tier1.bot.framesCompared).toBe(24)
    expect(report.tier1.bot.matchingFrames).toBe(21)
    expect(report.tier1.botCatalog.zeroDivergenceCells).toBe(1)
    expect(report.tier1.botCatalog.divergedCells).toBe(2)
    expect(report.tier1.botCatalog.blockedCells).toBe(1)
    expect(report.tier1.botCatalog.unrunCells).toBe(catalog.cells.length - 4)

    // Tier 2 verified coverage MUST NOT contain L37, L17, Andariel (156), Blood Raven (267), or NPCs!
    expect(report.tier2.combined.levels.act1NormalCoveredIds).toEqual([1, 2])
    expect(report.tier2.combined.levels.act1NormalDenominator).toBe(38)
    expect(report.tier2.combined.levels.excludedCowLevelObserved).toBe(true)
    expect(report.tier2.combined.levels.globalCoveredIds).toEqual([1, 2, 39])

    expect(report.tier2.combined.monsters.act1LevelsTxtCoveredIds).toEqual([5, 19, 63])
    expect(report.tier2.combined.monsters.act1PresetBossCoveredIds).toEqual([])
    expect(report.tier2.combined.monsters.excludedNpcIdsObserved).toEqual([
      147, 148, 150, 152, 154, 155,
    ])
    // Global non-NPC: 5, 19, 63, 289 (claygolem), 391 (hellbovine) = 5 out of 644 (ZERO town NPCs!)
    expect(report.tier2.combined.monsters.globalEnabledNonNpcCoveredIds).toEqual([
      5, 19, 63, 289, 391,
    ])
    expect(report.tier2.combined.monsters.globalEnabledNonNpcDenominator).toBe(644)

    // Skills: 47 (manual) + 53 (bot) -> 2 classic selected & cast
    expect(report.tier2.combined.skills.selectedClassicIds).toEqual([47, 53])
    expect(report.tier2.combined.skills.castClassicIds).toEqual([47, 53])

    // Quests: zero verified (diverged A1Q2 & A1Q6 traces excluded!)
    expect(report.tier2.combined.quests.verifiedFullQuestsCount).toBe(0)
    expect(report.tier2.combined.quests.verifiedMilestonesCount).toBe(0)

    // Diverged observations isolated in supplemental bucket ONLY
    expect(report.tier2.divergedSupplemental.divergedRecordingCount).toBe(2)
    expect(report.tier2.divergedSupplemental.act1LevelIdsObserved).toEqual([17, 37])
    expect(report.tier2.divergedSupplemental.act1HostileMonsterIdsObserved).toEqual([156, 267])
  })
})

// ============================================================================
// 3. Full Quest Chain Gating, Pre-Completion Guard, A1Q3 Decode & A1Q6 Act 2
// ============================================================================

describe('Quest Milestone & Full-Chain Verification (Option A S2C Evidence)', () => {
  const a1q1Milestones = catalog.cells.find((c) => c.goal === 'quest-a1q1-den-of-evil')!
    .expectedQuestMilestones
  const a1q3Milestones = catalog.cells.find((c) => c.goal === 'quest-a1q3-search-for-cain')!
    .expectedQuestMilestones
  const a1q6Milestones = catalog.cells.find((c) => c.goal === 'quest-a1q6-andariel-and-act2')!
    .expectedQuestMilestones

  it('requires ALL milestones for a full quest (partial milestones !== full quest)', () => {
    const manualDir = makeTempDir('k7-q-manual-')
    const botDir = makeTempDir('k7-q-bot-')
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })
    writePlayRecordingManifestAtomic(botDir, {
      recordings: [
        {
          name: 'g1-a1q1-den-of-evil',
          cellId: 'g1-a1q1-den-of-evil',
          group: 'G1',
          frames: 20,
          inputs: 2,
          dllFramesCompared: 18,
          dllMatchingFrames: 18,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
        },
      ],
    })

    // Partial A1Q1: enter Den (0x0010) + clear Den (0x2002), MISSING Akara reward (0x2001)
    writeGzippedTrace(botDir, 'g1-a1q1-den-of-evil', [
      { frame: 3, playerAreaId: 1, s2c: [buildS2C28Hex({ 1: 0x0000 })] },
      { frame: 8, playerAreaId: 8, s2c: [buildS2C28Hex({ 1: 0x0010 })] },
      { frame: 15, playerAreaId: 8, s2c: [buildS2C28Hex({ 1: 0x2012 })] },
    ])

    const partial = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    expect(partial.tier2.combined.quests.verifiedMilestonesCount).toBe(2)
    expect(partial.tier2.combined.quests.verifiedFullQuestsCount).toBe(0)
    const q1Partial = partial.tier2.combined.quests.chains.find((c) => c.questCode === 'A1Q1')!
    expect(q1Partial.verifiedMilestones).toBe(2)
    expect(q1Partial.totalMilestones).toBe(3)
    expect(q1Partial.fullyVerified).toBe(false)

    // Complete A1Q1: add Akara reward turn-in (0x2001; note bit 1 clears while bit 0 sets)
    writeGzippedTrace(botDir, 'g1-a1q1-den-of-evil', [
      { frame: 3, playerAreaId: 1, s2c: [buildS2C28Hex({ 1: 0x0000 })] },
      { frame: 8, playerAreaId: 8, s2c: [buildS2C28Hex({ 1: 0x0010 })] },
      { frame: 15, playerAreaId: 8, s2c: [buildS2C28Hex({ 1: 0x2012 })] },
      { frame: 19, playerAreaId: 1, s2c: [buildS2C28Hex({ 1: 0x2011, 41: 0x2002 })] },
    ])

    const complete = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    expect(complete.tier2.combined.quests.verifiedMilestonesCount).toBe(3)
    expect(complete.tier2.combined.quests.verifiedFullQuestsCount).toBe(1)
    const q1Done = complete.tier2.combined.quests.chains.find((c) => c.questCode === 'A1Q1')!
    expect(q1Done.fullyVerified).toBe(true)
  })

  it('rejects pre-completed save quest bits and prevents mixed 0x29/0x28 false transitions', () => {
    const preCompletedWords = Array.from({ length: 48 }, () => 0)
    preCompletedWords[1] = 0x2001
    const traceWithPreCompletedSave = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 1, s2c: [buildS2C28Hex({ 1: 0x2001 })] },
        { frame: 10, playerAreaId: 1, s2c: [buildS2C28Hex({ 1: 0x2001 })] },
      ]),
      'pre-completed',
      { initialQuestWords: preCompletedWords },
    )
    const akaraRewardMs = a1q1Milestones.find((m) => m.milestoneId === 'a1q1-akara-reward')!
    expect(evaluateMilestoneOnTrace(traceWithPreCompletedSave, akaraRewardMs)).toBeNull()

    // Standalone trace (no .d2s): fresh game 0x29=0 + pre-completed player 0x28=0x2001 at same frame
    // MUST NOT falsely look like an unset -> set transition!
    const mixedTrace = extractTraceEvidence(
      buildTraceNdjson([
        {
          frame: 5,
          playerAreaId: 1,
          s2c: [buildS2C29Hex({ 1: 0x0000 }), buildS2C28Hex({ 1: 0x2001 })],
        },
      ]),
      'mixed-29-28',
    )
    expect(evaluateMilestoneOnTrace(mixedTrace, akaraRewardMs)).toBeNull()
  })

  it('enforces Reviewer #2056 distinctness for A1Q3 a1q3-akara-decode-scroll (word[4] bit 3)', () => {
    const msPickup = a1q3Milestones.find((m) => m.milestoneId === 'a1q3-inifuss-scroll')!
    const msDecode = a1q3Milestones.find((m) => m.milestoneId === 'a1q3-akara-decode-scroll')!
    const freshWords = Array.from({ length: 48 }, () => 0)

    // Trace with ONLY Inifuss pickup (word[4] = 0x0008, 0x52[4] = 2) -> pickup passes, decode MUST FAIL
    const pickupOnly = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 5, s2c: [buildS2C28Hex({ 4: 0x0000 })] },
        {
          frame: 12,
          playerAreaId: 5,
          s2c: [buildS2C28Hex({ 4: 0x0008 }), buildS2C52Hex({ 4: 2 })],
        },
      ]),
      'a1q3-pickup-only',
      { initialQuestWords: freshWords },
    )
    expect(evaluateMilestoneOnTrace(pickupOnly, msPickup)).toBe('word-bitmask')
    expect(evaluateMilestoneOnTrace(pickupOnly, msDecode)).toBeNull()

    // Trace with S2C 0x50 (questId=4 Cairn Stone order) -> decode verified distinctly!
    const decodedVia50 = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 5, s2c: [buildS2C28Hex({ 4: 0x0000 })] },
        {
          frame: 20,
          playerAreaId: 1,
          s2c: [buildS2C28Hex({ 4: 0x0008 }), buildS2C50Hex(4, [0, 1, 2, 3, 4])],
        },
      ]),
      'a1q3-decode-50',
      { initialQuestWords: freshWords },
    )
    expect(evaluateMilestoneOnTrace(decodedVia50, msDecode)).toBe('word-bitmask+decode-proof')

    // Trace where Cairn Stones succeed (word[4] = 0x0018) -> decode verified distinctly!
    const decodedViaCairn = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 5, s2c: [buildS2C28Hex({ 4: 0x0000 })] },
        { frame: 30, playerAreaId: 4, s2c: [buildS2C28Hex({ 4: 0x0018 })] },
      ]),
      'a1q3-decode-cairn',
      { initialQuestWords: freshWords },
    )
    expect(evaluateMilestoneOnTrace(decodedViaCairn, msDecode)).toBe('word-bitmask+decode-proof')
  })

  it('verifies A1Q6 full chain including Warriv Act 2 arrival (word[7] + t0[7]===40 / S2C 0x03)', () => {
    const freshWords = Array.from({ length: 48 }, () => 0)
    const msAndariel = a1q6Milestones.find((m) => m.milestoneId === 'a1q6-kill-andariel')!
    const msWarrivTalk = a1q6Milestones.find((m) => m.milestoneId === 'a1q6-warriv-talk-complete')!
    const msAct2 = a1q6Milestones.find((m) => m.milestoneId === 'a1q6-warriv-travel-act2')!

    const fullQ6Trace = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 37, monsterClassIds: [156], s2c: [buildS2C28Hex({ 6: 0, 7: 0 })] },
        { frame: 15, playerAreaId: 37, s2c: [buildS2C28Hex({ 6: 0x2002, 7: 0 })] },
        { frame: 25, playerAreaId: 1, s2c: [buildS2C28Hex({ 6: 0x2001, 7: 0 })] },
        {
          frame: 30,
          playerAreaId: 40,
          s2c: [
            buildS2C03Hex(1, 40),
            buildS2C28Hex({ 6: 0x2001, 7: 0x2001 }),
            buildS2C61Hex(2),
          ],
        },
      ]),
      'g6-a1q6-full',
      { initialQuestWords: freshWords },
    )

    expect(evaluateMilestoneOnTrace(fullQ6Trace, msAndariel)).toBe('word-bitmask')
    expect(evaluateMilestoneOnTrace(fullQ6Trace, msWarrivTalk)).toBe('word-bitmask')
    expect(evaluateMilestoneOnTrace(fullQ6Trace, msAct2)).toBe('word-bitmask+act2-arrival')

    // Act 2 arrival alone (S2C 0x03 act=1, areaId=40 + t0[7]: 1 -> 40) from pre-Act2 save also verifies
    const arrivalOnlyTrace = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 1 },
        { frame: 10, playerAreaId: 40, s2c: [buildS2C03Hex(1, 40)] },
      ]),
      'g6-act2-arrival-only',
      { initialQuestWords: freshWords },
    )
    expect(evaluateMilestoneOnTrace(arrivalOnlyTrace, msAct2)).toBe('act2-arrival')

    // Pre-completed save with word[7] = 0x2001 already set MUST NOT falsely verify a1q6-warriv-travel-act2
    const alreadyAct2Words = Array.from({ length: 48 }, () => 0)
    alreadyAct2Words[7] = 0x2001
    const preAct2Trace = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 1 },
        { frame: 10, playerAreaId: 40, s2c: [buildS2C03Hex(1, 40)] },
      ]),
      'already-act2',
      { initialQuestWords: alreadyAct2Words },
    )
    expect(evaluateMilestoneOnTrace(preAct2Trace, msAct2)).toBeNull()
  })

  it('rejects D2Common:0x6FD7D140-normalized pre-completed .d2s saves (0x0001 / 0x8002) and standalone pre-unlocked Act 2 traces', () => {
    const msEnterDen = a1q1Milestones.find((m) => m.milestoneId === 'a1q1-enter-den')!
    const msClearDen = a1q1Milestones.find((m) => m.milestoneId === 'a1q1-clear-den')!
    const msAkaraReward = a1q1Milestones.find((m) => m.milestoneId === 'a1q1-akara-reward')!
    const msAct2 = a1q6Milestones.find((m) => m.milestoneId === 'a1q6-warriv-travel-act2')!

    // Case 1: Authentic game-saved `.d2s` with bit 13 stripped (`word[1] = 0x0001`)
    const q1NormalizedDone = Array.from({ length: 48 }, () => 0)
    q1NormalizedDone[1] = 0x0001
    expect(isPreCompletedInInitialSave(q1NormalizedDone, 1, 0x2001)).toBe(true)
    expect(isPreCompletedInInitialSave(q1NormalizedDone, 1, 0x2002)).toBe(true)
    expect(isPreCompletedInInitialSave(q1NormalizedDone, 1, 0x0010)).toBe(true)
    const traceFromNormalizedQ1Done = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 1, s2c: [buildS2C28Hex({ 1: 0x0001 })] },
        { frame: 10, playerAreaId: 8, s2c: [buildS2C28Hex({ 1: 0x2013 })] },
      ]),
      'q1-normalized-0001',
      { initialQuestWords: q1NormalizedDone },
    )
    expect(evaluateMilestoneOnTrace(traceFromNormalizedQ1Done, msEnterDen)).toBeNull()
    expect(evaluateMilestoneOnTrace(traceFromNormalizedQ1Done, msClearDen)).toBeNull()
    expect(evaluateMilestoneOnTrace(traceFromNormalizedQ1Done, msAkaraReward)).toBeNull()

    // Case 2: Authentic game-saved `.d2s` with reward pending (`word[1] = 0x8002`, bit 13 stripped)
    // MUST reject `a1q1-clear-den` (0x2002), while STILL allowing `a1q1-akara-reward` (0x2001) on turn-in!
    const q1NormalizedPending = Array.from({ length: 48 }, () => 0)
    q1NormalizedPending[1] = 0x8002
    expect(isPreCompletedInInitialSave(q1NormalizedPending, 1, 0x2002)).toBe(true)
    expect(isPreCompletedInInitialSave(q1NormalizedPending, 1, 0x2001)).toBe(false)
    const traceFromPendingTurnIn = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 1, s2c: [buildS2C28Hex({ 1: 0x2002 })] },
        { frame: 10, playerAreaId: 1, s2c: [buildS2C28Hex({ 1: 0x2001 })] },
      ]),
      'q1-normalized-8002-turnin',
      { initialQuestWords: q1NormalizedPending },
    )
    expect(evaluateMilestoneOnTrace(traceFromPendingTurnIn, msClearDen)).toBeNull()
    expect(evaluateMilestoneOnTrace(traceFromPendingTurnIn, msAkaraReward)).toBe('word-bitmask')

    // Case 3: Authentic game-saved `.d2s` with Act 2 already unlocked (`word[7] = 0x0001`, bit 13 stripped)
    const act2NormalizedDone = Array.from({ length: 48 }, () => 0)
    act2NormalizedDone[7] = 0x0001
    expect(isPreCompletedInInitialSave(act2NormalizedDone, 7, 0x2001)).toBe(true)
    const traceFromNormalizedAct2 = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 1, s2c: [buildS2C28Hex({ 7: 0x0001 })] },
        { frame: 10, playerAreaId: 40, s2c: [buildS2C03Hex(1, 40), buildS2C28Hex({ 7: 0x2001 })] },
      ]),
      'act2-normalized-0001',
      { initialQuestWords: act2NormalizedDone },
    )
    expect(evaluateMilestoneOnTrace(traceFromNormalizedAct2, msAct2)).toBeNull()

    // Case 4: Standalone trace (`initialQuestWords === null`) whose initial 0x28 already has `word[7] & 0x0001`
    // MUST reject `'act2-arrival'` when traveling Act 1 -> Act 2 via waypoint or repeat Warriv talk
    const standalonePreUnlockedBeforeArrival = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 1, s2c: [buildS2C28Hex({ 7: 0x0001 })] },
        { frame: 10, playerAreaId: 40, s2c: [buildS2C03Hex(1, 40)] },
      ]),
      'standalone-act2-pre-unlocked',
    )
    expect(evaluateMilestoneOnTrace(standalonePreUnlockedBeforeArrival, msAct2)).toBeNull()

    const standaloneBare0001OnArrival = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 1 },
        { frame: 10, playerAreaId: 40, s2c: [buildS2C03Hex(1, 40), buildS2C28Hex({ 7: 0x0001 })] },
      ]),
      'standalone-act2-bare-0001',
    )
    expect(evaluateMilestoneOnTrace(standaloneBare0001OnArrival, msAct2)).toBeNull()

    // Positive control: standalone first-time Warriv travel emits `0x28(word[7]=0x2001)` on arrival frame
    const standaloneFreshTravel = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 1 },
        { frame: 10, playerAreaId: 40, s2c: [buildS2C03Hex(1, 40), buildS2C28Hex({ 7: 0x2001 })] },
      ]),
      'standalone-act2-fresh-2001',
    )
    expect(evaluateMilestoneOnTrace(standaloneFreshTravel, msAct2)).toBe('act2-arrival')
  })

  it('merges multi-cell quests by questCode with milestone deduplication (keeping act1QuestDenominator === 6)', () => {
    const origQ6Cell = catalog.cells.find((c) => c.goal === 'quest-a1q6-andariel-and-act2')!
    const msAndariel = a1q6Milestones.find((m) => m.milestoneId === 'a1q6-kill-andariel')!
    const msWarrivTalk = a1q6Milestones.find((m) => m.milestoneId === 'a1q6-warriv-talk-complete')!
    const msAct2 = a1q6Milestones.find((m) => m.milestoneId === 'a1q6-warriv-travel-act2')!

    const splitCatalog: Act1CatalogDocument = {
      ...catalog,
      cells: [
        ...catalog.cells.filter((c) => c.cellId !== origQ6Cell.cellId),
        {
          ...origQ6Cell,
          cellId: 'g6-a1q6-andariel-part1',
          title: 'A1Q6 Part 1 (Andariel + Warriv talk)',
          expectedQuestMilestones: [msAndariel, msWarrivTalk],
        },
        {
          ...origQ6Cell,
          cellId: 'g6-a1q6-warriv-part2',
          title: 'A1Q6 Part 2 (Warriv Act 2 travel checkpoint)',
          // Deliberately repeat msWarrivTalk to verify milestoneId deduplication
          expectedQuestMilestones: [msWarrivTalk, msAct2],
        },
      ],
    }

    const mergedChains = extractCatalogQuestChains(splitCatalog)
    expect(mergedChains.length).toBe(6)
    const q6Chain = mergedChains.find((ch) => ch.questCode === 'A1Q6')!
    expect(q6Chain.milestones.map((m) => m.milestoneId)).toEqual([
      'a1q6-kill-andariel',
      'a1q6-warriv-talk-complete',
      'a1q6-warriv-travel-act2',
    ])

    // Verify end-to-end aggregation across two separate zero-divergence recordings completes A1Q6 (1 / 6)
    const manualDir = makeTempDir('k7-split-q6-manual-')
    const botDir = makeTempDir('k7-split-q6-bot-')
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })
    writePlayRecordingManifestAtomic(botDir, {
      recordings: [
        {
          name: 'g6-a1q6-andariel-part1',
          cellId: 'g6-a1q6-andariel-part1',
          group: 'G6',
          frames: 20,
          inputs: 2,
          dllFramesCompared: 18,
          dllMatchingFrames: 18,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
        },
        {
          name: 'g6-a1q6-warriv-part2',
          cellId: 'g6-a1q6-warriv-part2',
          group: 'G6',
          frames: 15,
          inputs: 2,
          dllFramesCompared: 13,
          dllMatchingFrames: 13,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
        },
      ],
    })
    writeGzippedTrace(botDir, 'g6-a1q6-andariel-part1', [
      { frame: 3, playerAreaId: 37, s2c: [buildS2C28Hex({ 6: 0 })] },
      { frame: 10, playerAreaId: 37, s2c: [buildS2C28Hex({ 6: 0x2002 })] },
      { frame: 18, playerAreaId: 1, s2c: [buildS2C28Hex({ 6: 0x2001 })] },
    ])
    writeGzippedTrace(botDir, 'g6-a1q6-warriv-part2', [
      { frame: 3, playerAreaId: 1, s2c: [buildS2C28Hex({ 7: 0 })] },
      { frame: 12, playerAreaId: 40, s2c: [buildS2C03Hex(1, 40), buildS2C28Hex({ 7: 0x2001 })] },
    ])

    const splitReport = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog: splitCatalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    expect(splitReport.tier2.combined.quests.act1QuestDenominator).toBe(6)
    expect(splitReport.tier2.combined.quests.act1MilestoneDenominator).toBe(19)
    expect(splitReport.tier2.combined.quests.verifiedMilestonesCount).toBe(3)
    expect(splitReport.tier2.combined.quests.verifiedFullQuestsCount).toBe(1)
    expect(splitReport.tier2.combined.quests.chains.filter((ch) => ch.questCode === 'A1Q6').length).toBe(1)
    expect(
      splitReport.tier2.combined.quests.chains.find((ch) => ch.questCode === 'A1Q6')!.fullyVerified,
    ).toBe(true)
  })
})

// ============================================================================
// 4. Tier 3 Floor Gate & `docs/oracle/coverage.md` `--check` Drift Detection
// ============================================================================

describe('Tier 3 DLL Coverage Floor & Coverage Doc Sync (--write-docs / --check)', () => {
  it('passes Tier 3 floor at 4,416 / 4,810 (91.81%) and fails loudly at 4,415 / 4,810 (91.79%)', () => {
    const atFloor = makePassingDllCoverage(4416)
    expect(atFloor.combinedPct).toBe(91.81)
    expect(atFloor.floorPassed).toBe(true)
    expect(() => assertDllCoverageFloor(atFloor)).not.toThrow()

    const belowFloor = makePassingDllCoverage(4415)
    expect(belowFloor.combinedPct).toBe(91.79)
    expect(belowFloor.floorPassed).toBe(false)
    expect(() => assertDllCoverageFloor(belowFloor)).toThrow(/floor violated/)
  })

  it('splices markers idempotently, detects stale drift, and rejects malformed markers', () => {
    const manualDir = makeTempDir('k7-doc-manual-')
    const botDir = makeTempDir('k7-doc-bot-')
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })
    writePlayRecordingManifestAtomic(botDir, { recordings: [] })

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    const section = renderCoverageMarkdownSection(report)
    const baseDoc = '# Coverage\n\nExisting archival sections.\n'

    // Append when markers absent
    const withSection = applyK7MetricsSectionToMarkdown(baseDoc, section)
    expect(withSection.startsWith('# Coverage\n\nExisting archival sections.\n\n')).toBe(true)
    expect(checkCoverageDocSync(withSection, report).upToDate).toBe(true)

    // Idempotent second application
    const secondApply = applyK7MetricsSectionToMarkdown(withSection, section)
    expect(secondApply).toBe(withSection)

    // Drift detection when content inside markers goes stale
    const staleDoc = withSection.replace('3,516', '3,000')
    const staleCheck = checkCoverageDocSync(staleDoc, report)
    expect(staleCheck.upToDate).toBe(false)
    expect(staleCheck.hasMarkers).toBe(true)
    expect(staleCheck.reason).toMatch(/stale/)

    // Missing markers -> check reports false
    expect(checkCoverageDocSync(baseDoc, report).upToDate).toBe(false)

    // Partial / reversed / duplicate markers -> throw loudly on write
    expect(() =>
      applyK7MetricsSectionToMarkdown(`${baseDoc}\n${K7_METRICS_START_MARKER}\n`, section),
    ).toThrow(/Malformed/)
    expect(() =>
      applyK7MetricsSectionToMarkdown(
        `${K7_METRICS_END_MARKER}\n${K7_METRICS_START_MARKER}\n`,
        section,
      ),
    ).toThrow(/precedes/)
    expect(() =>
      applyK7MetricsSectionToMarkdown(`${withSection}\n${withSection}`, section),
    ).toThrow(/Duplicate/)
  })

  it(
    'CLI --check exits 1 on stale doc and exits 0 after --write-docs on a temp coverage doc',
    () => {
      const tmpDir = makeTempDir('k7-cli-doc-')
      const manualDir = makeTempDir('k7-cli-manual-')
      const botDir = makeTempDir('k7-cli-bot-')
      writePlayRecordingManifestAtomic(manualDir, {
        recordings: [
          {
            name: 'cli-smoke-rec',
            issue: 9999,
            frames: 5,
            inputs: 1,
            dllFramesCompared: 3,
            dllMatchingFrames: 3,
            dllFirstDivergence: null,
            dllFirstStateDivergence: null,
          },
        ],
      })
      writeGzippedTrace(manualDir, 'cli-smoke-rec', [
        { frame: 3, playerAreaId: 1, monsterClassIds: [148] },
        { frame: 4, playerAreaId: 2, monsterClassIds: [5] },
      ])
      writePlayRecordingManifestAtomic(botDir, { recordings: [] })

      const docPath = join(tmpDir, 'coverage.md')
      writeFileSync(docPath, '# Temporary Coverage Doc\n\nPreserved body.\n', 'utf8')
      const dirFlags = ['--manual-dir', manualDir, '--bot-dir', botDir, '--docs', docPath]

      // Missing markers -> --check returns 1 (explicit opt-in skips K7 baseline on synthetic 1-recording set)
      expect(
        runReportParityMetricsCli(['--check', '--skip-k7-baseline-check', ...dirFlags]),
      ).toBe(1)

      // --write-docs succeeds (exit 0) and updates file
      expect(
        runReportParityMetricsCli(['--write-docs', '--skip-k7-baseline-check', ...dirFlags]),
      ).toBe(0)
      const written = readFileSync(docPath, 'utf8')
      expect(written).toContain('Preserved body.')
      expect(written).toContain(K7_METRICS_START_MARKER)
      expect(written).toContain(K7_METRICS_END_MARKER)

      // --check now exits 0
      expect(
        runReportParityMetricsCli(['--check', '--skip-k7-baseline-check', ...dirFlags]),
      ).toBe(0)

      // Mutate inside markers -> --check detects drift and returns 1
      const mutated = written.replace('3,516', '3,000')
      expect(mutated).not.toBe(written)
      writeFileSync(docPath, mutated, 'utf8')
      expect(
        runReportParityMetricsCli(['--check', '--skip-k7-baseline-check', ...dirFlags]),
      ).toBe(1)
    },
    30_000,
  )
})

// ============================================================================
// 5. Live Reproducibility Against Committed Repository State
// ============================================================================

describe('Live Repository Parity Metrics Reproducibility (15 Manual Recordings + coverage.md)', () => {
  let liveReport: ParityMetricsReport

  beforeAll(() => {
    liveReport = computeParityMetrics({ extractedData: extracted })
  }, 300_000)

  it('reproduces exact Tier 1, Tier 2, and Tier 3 baseline numbers on the 19 manual recordings', () => {
    // Tier 1: Manual 19/19 zero-divergence, 233,946/233,946 compared frames
    expect(liveReport.tier1.manual).toEqual({
      totalRecordings: 19,
      zeroDivergenceCount: 19,
      divergedCount: 0,
      blockedCount: 0,
      recordingZeroDivergencePct: 100,
      framesCompared: 233946,
      matchingFrames: 233946,
      frameMatchPct: 100,
    })
    expect(liveReport.tier1.botCatalog.totalCells).toBeGreaterThanOrEqual(catalog.cells.length)
    expect(liveReport.tier1.botCatalog.totalCells).toBeGreaterThanOrEqual(28)

    // Tier 2 — Manual Pre-Pilot Baseline (DLL-trace F3+ ONLY)
    const manual = liveReport.tier2.manual
    expect(manual.levels.act1NormalCoveredIds).toEqual([
      1, 2, 3, 5, 6, 8, 17, 20, 21, 22, 23, 24, 25, 27, 28,
    ])
    expect(manual.levels.act1NormalCoveredCount).toBe(15)
    expect(manual.levels.act1NormalDenominator).toBe(38)
    expect(manual.levels.globalCoveredCount).toBe(50)
    expect(manual.levels.globalDenominator).toBe(136)

    expect(manual.monsters.act1LevelsTxtCoveredIds).toEqual([
      0, 1, 5, 6, 16, 19, 20, 21, 25, 28, 38, 43, 45, 55, 57, 58, 59, 60, 63, 64, 66, 162, 165,
      170, 207, 384,
    ])
    expect(manual.monsters.act1LevelsTxtDenominator).toBe(56)
    expect(manual.monsters.act1PresetBossCoveredIds).toEqual([267, 402])
    expect(manual.monsters.act1PresetBossDenominator).toBe(5)
    expect(manual.monsters.act1CombinedHostileCoveredCount).toBe(28)
    expect(manual.monsters.act1CombinedHostileDenominator).toBe(61)
    expect(manual.monsters.excludedNpcIdsObserved).toEqual([
      147, 148, 150, 152, 154, 155, 175, 176, 177, 178, 195, 196, 198, 199, 200, 201, 202, 203,
      244, 245, 246, 252, 253, 254, 255, 257, 264, 265, 294, 296, 331, 367, 405, 406, 408, 511,
      512, 513, 515, 520,
    ])
    expect(manual.monsters.globalEnabledNonNpcCoveredCount).toBe(204)
    expect(manual.monsters.globalEnabledNonNpcDenominator).toBe(644)

    expect(manual.skills.selectedClassicCount).toBe(113)
    expect(manual.skills.classicDenominator).toBe(150)
    expect(manual.skills.selectedLodCount).toBe(132)
    expect(manual.skills.lodDenominator).toBe(210)
    expect(manual.skills.selectedAllCount).toBe(133)
    expect(manual.skills.castClassicCount).toBe(93)
    expect(manual.skills.castLodCount).toBe(109)
    expect(manual.skills.castAllCount).toBe(111)
    expect(manual.skills.unattributedCastPackets).toBe(0)

    expect(manual.quests.verifiedFullQuestsCount).toBe(3)
    expect(manual.quests.act1QuestDenominator).toBe(6)
    expect(manual.quests.verifiedMilestonesCount).toBe(10)
    expect(manual.quests.act1MilestoneDenominator).toBe(19)
    expect(manual.quests.s2cPacketCounts.pkt28QuestInfo).toBe(111)
    expect(manual.quests.s2cPacketCounts.pkt29GameQuestLog).toBe(53)
    expect(manual.quests.s2cPacketCounts.pkt5DQuestStatus).toBe(46)

    // Tier 3 — Real-DLL Function Coverage Floor
    expect(liveReport.tier3.combinedExecuted).toBeGreaterThanOrEqual(DLL_COVERAGE_FLOOR_EXECUTED)
    expect(liveReport.tier3.combinedPct).toBeGreaterThanOrEqual(DLL_COVERAGE_FLOOR_PCT)
    expect(liveReport.tier3.floorPassed).toBe(true)
  })

  it('keeps docs/oracle/coverage.md K7 metrics section in exact sync with live metrics', () => {
    const docText = readFileSync(DEFAULT_COVERAGE_DOC_PATH, 'utf8')
    const check = checkCoverageDocSync(docText, liveReport)
    expect(check.hasMarkers).toBe(true)
    expect(check.upToDate).toBe(true)
    expect(check.reason).toBeNull()
  })
})

// ============================================================================
// 6. [#2067] Multi-Act Normal Metrics (27 Quests / 84 Milestones + Multi-Catalog)
// ============================================================================

describe('[#2067] Multi-Act Normal Metrics (27 Quests / 84 Milestones & Multi-Catalog Aggregation)', () => {
  const milestoneById = new Map(
    QUEST_CHAIN_DEFINITIONS.flatMap((c) => c.milestones.map((m) => [m.milestoneId, m] as const)),
  )

  it('defines all 27 main quests (82 milestones) + Cow Portal (2 milestones) = 84 milestones total', () => {
    const mainChains = QUEST_CHAIN_DEFINITIONS.filter((c) => c.actScope !== 'cow')
    const cowChains = QUEST_CHAIN_DEFINITIONS.filter((c) => c.actScope === 'cow')
    expect(mainChains).toHaveLength(27)
    expect(cowChains).toHaveLength(1)

    const byAct = new Map<string, { quests: number; milestones: number }>()
    for (const c of QUEST_CHAIN_DEFINITIONS) {
      const k = String(c.actScope)
      const prev = byAct.get(k) ?? { quests: 0, milestones: 0 }
      byAct.set(k, { quests: prev.quests + 1, milestones: prev.milestones + c.milestones.length })
    }
    expect(byAct.get('1')).toEqual({ quests: 6, milestones: 19 })
    expect(byAct.get('2')).toEqual({ quests: 6, milestones: 20 })
    expect(byAct.get('3')).toEqual({ quests: 6, milestones: 18 })
    expect(byAct.get('4')).toEqual({ quests: 3, milestones: 10 })
    expect(byAct.get('5')).toEqual({ quests: 6, milestones: 15 })
    expect(byAct.get('cow')).toEqual({ quests: 1, milestones: 2 })

    const mainMilestoneCount = mainChains.reduce((s, c) => s + c.milestones.length, 0)
    expect(mainMilestoneCount).toBe(82)
    expect(milestoneById.size).toBe(84)
  })

  it('enforces exact Option A S2C rules for C3 A2Q4, C4 A4Q3, C8 A2Q6/A5Q2/A5Q3, C9 A5Q6, consumables, and Cow Portal', () => {
    const makeInitWords = (entries: Readonly<Record<number, number>>): number[] => {
      const words = new Array<number>(48).fill(0)
      for (const [k, v] of Object.entries(entries)) {
        words[Number.parseInt(k, 10)] = v
      }
      return words
    }

    // C3: A2Q4 `a2q4-enter-arcane` verifies `w12 & 0x0020`, `a2q4-horazons-journal` verifies `w12 & 0x2001`,
    // and pre-completed `w12 & 0x0001` is flagged by `isPreCompletedInInitialSave`.
    const a2q4Enter = milestoneById.get('a2q4-enter-arcane')!
    const a2q4Journal = milestoneById.get('a2q4-horazons-journal')!
    const a2q4Trace = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 74, s2c: [buildS2C28Hex({ 12: 0x0000 })] },
        { frame: 25, playerAreaId: 74, s2c: [buildS2C28Hex({ 12: 0x0020 })] },
        { frame: 40, playerAreaId: 74, s2c: [buildS2C28Hex({ 12: 0x2021 })] },
      ]),
      'a2q4-test',
    )
    expect(evaluateMilestoneOnTrace(a2q4Trace, a2q4Enter)).toBe('word-bitmask')
    expect(evaluateMilestoneOnTrace(a2q4Trace, a2q4Journal)).toBe('word-bitmask')
    expect(
      isPreCompletedInInitialSave(
        makeInitWords({ 12: 0x0001 }),
        a2q4Journal.questWordIndex,
        a2q4Journal.requiredBitsMask,
      ),
    ).toBe(true)

    // C4: A4Q3 Diablo Kill accepts Expansion `w26 & 0x2001` (not Classic-only 0x00C0),
    // and `a4q3-enter-act5` accepts `w28 & 0x2001` + `S2C 0x61 0x05` / L109 Harrogath.
    const a4q3Kill = milestoneById.get('a4q3-kill-diablo')!
    const a4q3Enter = milestoneById.get('a4q3-enter-act5')!
    const a4q3Trace = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 108, monsterClassIds: [243], s2c: [buildS2C28Hex({ 26: 0, 28: 0 })] },
        { frame: 50, playerAreaId: 108, s2c: [buildS2C28Hex({ 26: 0x2001, 28: 0 })] },
        {
          frame: 80,
          playerAreaId: 109,
          s2c: [buildS2C61Hex(5), buildS2C03Hex(4, 109), buildS2C28Hex({ 26: 0x2001, 28: 0x2001 })],
        },
      ]),
      'a4q3-test',
    )
    expect(evaluateMilestoneOnTrace(a4q3Trace, a4q3Kill)).not.toBeNull()
    expect(evaluateMilestoneOnTrace(a4q3Trace, a4q3Enter)).not.toBeNull()

    // C8: A2Q6 Tyrael/Jerhyn/Meshif+Sail (`w14 & 0x0020`, `w14 & 0x2008`, `w14 & 0x0010` + `w15 & 0x2001` + `S2C 0x61 0x03`).
    const a2q6Trace = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 73, monsterClassIds: [211], s2c: [buildS2C28Hex({ 14: 0, 15: 0 })] },
        { frame: 30, playerAreaId: 73, s2c: [buildS2C28Hex({ 14: 0x0020 })] },
        { frame: 40, playerAreaId: 40, s2c: [buildS2C28Hex({ 14: 0x2028 })] },
        {
          frame: 60,
          playerAreaId: 75,
          s2c: [buildS2C61Hex(3), buildS2C03Hex(2, 75), buildS2C28Hex({ 14: 0x2039, 15: 0x2001 })],
        },
      ]),
      'a2q6-test',
    )
    expect(evaluateMilestoneOnTrace(a2q6Trace, milestoneById.get('a2q6-kill-duriel')!)).not.toBeNull()
    expect(evaluateMilestoneOnTrace(a2q6Trace, milestoneById.get('a2q6-talk-tyrael')!)).not.toBeNull()
    expect(evaluateMilestoneOnTrace(a2q6Trace, milestoneById.get('a2q6-talk-jerhyn')!)).not.toBeNull()
    expect(
      evaluateMilestoneOnTrace(a2q6Trace, milestoneById.get('a2q6-meshif-talk-and-sail')!),
    ).not.toBeNull()

    // C8: A5Q2 accepts `w36 & 0x2002` + ANY of reward-tier bits `0x0020 | 0x0040 | 0x0080`.
    const a5q2Free = milestoneById.get('a5q2-free-barbarians')!
    for (const tierBit of [0x0020, 0x0040, 0x0080]) {
      const t = extractTraceEvidence(
        buildTraceNdjson([
          { frame: 3, playerAreaId: 111, s2c: [buildS2C28Hex({ 36: 0x0000 })] },
          { frame: 40, playerAreaId: 111, s2c: [buildS2C28Hex({ 36: 0x2002 | tierBit })] },
        ]),
        `a5q2-tier-${tierBit.toString(16)}`,
      )
      expect(evaluateMilestoneOnTrace(t, a5q2Free)).not.toBeNull()
    }

    // C8: A5Q3 `a5q3-malah-scroll-and-anya-rare` verifies `w37 & 0x0701 === 0x0701` (bits 0+8+9+10).
    const a5q3Final = milestoneById.get('a5q3-malah-scroll-and-anya-rare')!
    const a5q3Trace = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 109, s2c: [buildS2C28Hex({ 37: 0x2002 })] },
        { frame: 25, playerAreaId: 109, s2c: [buildS2C28Hex({ 37: 0x2182 })] },
        { frame: 40, playerAreaId: 109, s2c: [buildS2C28Hex({ 37: 0x2781 })] },
      ]),
      'a5q3-test',
    )
    expect(evaluateMilestoneOnTrace(a5q3Trace, a5q3Final)).not.toBeNull()

    // C9: A5Q6 `a5q6-destruction-end-portal` accepts `S2C 0x61 0x07` directly (even without a follow-up 0x28),
    // and rejects traces whose initial `.d2s` already had `w40 & 0x0400` pre-set.
    const a5q6Portal = milestoneById.get('a5q6-destruction-end-portal')!
    const a5q6PortalNdjson = buildTraceNdjson([
      { frame: 3, playerAreaId: 132, s2c: [buildS2C28Hex({ 40: 0x2001 })] },
      { frame: 20, playerAreaId: 109, s2c: [buildS2C61Hex(7)] },
    ])
    expect(
      evaluateMilestoneOnTrace(
        extractTraceEvidence(a5q6PortalNdjson, 'a5q6-portal-fresh', {
          initialQuestWords: makeInitWords({ 40: 0x0000 }),
        }),
        a5q6Portal,
      ),
    ).toBe('completion-61-07')
    expect(
      evaluateMilestoneOnTrace(
        extractTraceEvidence(a5q6PortalNdjson, 'a5q6-portal-preset', {
          initialQuestWords: makeInitWords({ 40: 0x0401 }),
        }),
        a5q6Portal,
      ),
    ).toBeNull()

    // Consumable bit-5 clear (`1 -> 0` transition) for A2Q1 Book of Skill (`w9`).
    const a2q1Book = milestoneById.get('a2q1-use-book')!
    const a2q1BookTrace = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 49, s2c: [buildS2C28Hex({ 9: 0x2022 })] },
        { frame: 20, playerAreaId: 49, s2c: [buildS2C28Hex({ 9: 0x2002 })] },
      ]),
      'a2q1-book-test',
    )
    expect(evaluateMilestoneOnTrace(a2q1BookTrace, a2q1Book)).toBe('word-bitmask-clear')

    // Cow Portal (`w4` bit 11 `0x0800` / bit 10 `0x0400`): NOT falsely blocked by A1Q3 `w4 & 0x0001`,
    // and properly blocked if `0x0800` / `0x0400` was already set in the initial `.d2s`!
    const cowTransmute = milestoneById.get('cow-transmute-portal')!
    const cowClear = milestoneById.get('cow-enter-and-clear')!
    const cowNdjson = buildTraceNdjson([
      { frame: 3, playerAreaId: 1, s2c: [buildS2C28Hex({ 4: 0x0001 })] },
      { frame: 20, playerAreaId: 1, s2c: [buildS2C29Hex({ 4: 0x0800 })] },
      { frame: 35, playerAreaId: 39, monsterClassIds: [391], s2c: [buildS2C28Hex({ 4: 0x0401 })] },
    ])
    const cowTraceWithA1Q3Done = extractTraceEvidence(cowNdjson, 'cow-test-a1q3-done', {
      initialQuestWords: makeInitWords({ 4: 0x0001 }),
    })
    expect(evaluateMilestoneOnTrace(cowTraceWithA1Q3Done, cowTransmute)).not.toBeNull()
    expect(evaluateMilestoneOnTrace(cowTraceWithA1Q3Done, cowClear)).not.toBeNull()

    const cowTraceAlreadyDone = extractTraceEvidence(cowNdjson, 'cow-test-already-done', {
      initialQuestWords: makeInitWords({ 4: 0x0c01 }),
    })
    expect(evaluateMilestoneOnTrace(cowTraceAlreadyDone, cowTransmute)).toBeNull()
    expect(evaluateMilestoneOnTrace(cowTraceAlreadyDone, cowClear)).toBeNull()
  })

  it('aggregates multi-Act catalogs in computeBotCatalogProgress so Act 2..5 & Cow recordings are never falsely flagged as extra', () => {
    const act2Catalog: ActCatalogDocument = {
      schemaVersion: 1,
      act: 2,
      difficulty: 0,
      excludedLevels: [133, 134, 135, 136],
      cells: [
        {
          cellId: 'a2g1-town-sewers',
          group: 'A2G1',
          title: 'Act 2 Sewers',
          prereqSave: 'tests/fixtures/oracle/saves/k8/k8a-a2-fresh.d2s',
          seed: 12345,
          difficulty: 0,
          maxFrames: 2000,
          goal: 'visit-and-clear-levels',
          targetLevels: [40, 47],
          expectedMonsters: [3],
          expectedSkills: [47],
          expectedQuestMilestones: [],
        },
      ],
    }
    const cowCatalog: ActCatalogDocument = {
      schemaVersion: 1,
      act: 'cow',
      difficulty: 0,
      excludedLevels: [133, 134, 135, 136],
      cells: [
        {
          cellId: 'cow-moo-moo-farm',
          group: 'COW',
          title: 'Cow Level',
          prereqSave: 'tests/fixtures/oracle/saves/k8/k8b-cow-ready.d2s',
          seed: 12345,
          difficulty: 0,
          maxFrames: 2000,
          goal: 'quest-cow-portal',
          targetLevels: [39],
          expectedMonsters: [391],
          expectedSkills: [47],
          expectedQuestMilestones: [],
        },
      ],
    }
    const botManifest: PlayRecordingManifest = {
      recordings: [
        {
          name: 'a2g1-town-sewers',
          frames: 100,
          inputs: 10,
          dllFramesCompared: 98,
          dllMatchingFrames: 98,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          cellId: 'a2g1-town-sewers',
          group: 'A2G1',
        },
        {
          name: 'cow-moo-moo-farm',
          frames: 100,
          inputs: 10,
          dllFramesCompared: 98,
          dllMatchingFrames: 98,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          cellId: 'cow-moo-moo-farm',
          group: 'COW',
        },
      ],
    }

    const progress = computeBotCatalogProgress(botManifest, [catalog, act2Catalog, cowCatalog])
    expect(progress.totalCells).toBe(catalog.cells.length + 2)
    expect(progress.loadedScopes).toEqual([1, 2, 'cow'])
    expect(progress.zeroDivergenceCells).toBe(2)
    expect(progress.extraBotRecordingsOutsideCatalog).toEqual([])
    expect(progress.byGroup.find((g) => g.group === 'A2G1')?.zeroDivergenceCells).toBe(1)
    expect(progress.byGroup.find((g) => g.group === 'COW')?.zeroDivergenceCells).toBe(1)
  })

  it('populates global Normal (132 levels / 244 monsters / 23 bosses / 27 quests / 84 milestones) on live report', () => {
    const live = computeParityMetrics({ extractedData: extracted, catalog })
    const combined = live.tier2.combined
    expect(combined.levels.globalNormalPlayableDenominator).toBe(132)
    expect(Object.keys(combined.levels.byAct)).toHaveLength(6)
    expect(combined.monsters.globalNormalLevelsTxtDenominator).toBe(244)
    expect(combined.monsters.globalPresetBossSlotsDenominator).toBe(23)
    expect(Object.keys(combined.monsters.byAct)).toHaveLength(6)
    expect(combined.quests.globalQuestDenominator).toBe(27)
    expect(combined.quests.globalMilestoneDenominator).toBe(82)
    expect(combined.quests.cowPortalMilestoneDenominator).toBe(2)
    expect(combined.quests.totalWithCowMilestoneDenominator).toBe(84)
    expect(combined.quests.allChains).toHaveLength(28)
    // Act 1 K7 baseline never regresses: 38/38 levels, 56/56 + 5/5 monsters, 6/6 quests (19/19).
    expect(combined.levels.act1NormalCoveredCount).toBe(38)
    expect(combined.monsters.act1LevelsTxtCoveredCount).toBe(56)
    expect(combined.monsters.act1PresetBossCoveredCount).toBe(5)
    expect(combined.quests.verifiedFullQuestsCount).toBe(6)
    expect(combined.quests.verifiedMilestonesCount).toBe(19)
  })

  it('enforces requireComplete: true across all sibling Normal catalogs (Acts 2-5 and Cow) in loadDefaultSiblingActCatalogs', () => {
    const worldData = extractAllNormalCatalogData()
    const oracleDir = dirname(DEFAULT_ACT1_CATALOG_PATH)

    // Committed repo catalogs pass completeness validation across all 5 sibling scopes.
    const committedSiblings = loadDefaultSiblingActCatalogs(oracleDir, worldData)
    expect(committedSiblings.map((c) => c.act)).toEqual([2, 3, 4, 5, 'cow'])

    // Dropping a cell from Act 5 (`act5-normal-catalog.json`) in a temp dir MUST throw `ActCatalogValidationError`.
    const act5TmpDir = makeTempDir('k8b-req-complete-a5-')
    const act5Raw = JSON.parse(
      readFileSync(join(oracleDir, CATALOG_FILENAMES_BY_SCOPE[5]), 'utf8'),
    ) as ActCatalogDocument
    writeFileSync(
      join(act5TmpDir, CATALOG_FILENAMES_BY_SCOPE[5]),
      JSON.stringify({ ...act5Raw, cells: act5Raw.cells.slice(0, -1) }, null, 2),
      'utf8',
    )
    expect(() => loadDefaultSiblingActCatalogs(act5TmpDir, worldData)).toThrow(
      ActCatalogValidationError,
    )

    // Dropping a required milestone from Cow (`cow-normal-catalog.json`) in a temp dir MUST throw `ActCatalogValidationError`.
    const cowTmpDir = makeTempDir('k8b-req-complete-cow-')
    const cowRaw = JSON.parse(
      readFileSync(join(oracleDir, CATALOG_FILENAMES_BY_SCOPE.cow), 'utf8'),
    ) as ActCatalogDocument
    const incompleteCowCells = cowRaw.cells.map((cell) => ({
      ...cell,
      expectedQuestMilestones: cell.expectedQuestMilestones.filter(
        (m) => m.milestoneId !== 'cow-enter-and-clear',
      ),
    }))
    writeFileSync(
      join(cowTmpDir, CATALOG_FILENAMES_BY_SCOPE.cow),
      JSON.stringify({ ...cowRaw, cells: incompleteCowCells }, null, 2),
      'utf8',
    )
    expect(() => loadDefaultSiblingActCatalogs(cowTmpDir, worldData)).toThrow(
      ActCatalogValidationError,
    )
  })

  it('tracks selectable/castable LoD skill denominators and live MonAI coverage resolved from MonStats.AI -> MonAI.txt (#2100)', () => {
    const manualDir = makeTempDir('k9-monai-manual-')
    const botDir = makeTempDir('k9-monai-bot-')

    // Write a synthetic zero-divergence bot trace containing Druid & Assassin skills + expansion summons/traps.
    writeGzippedTrace(botDir, 'exp-synthetic', [
      {
        frame: 3,
        playerAreaId: 2,
        monsterClassIds: [410, 413, 416, 417, 418, 419, 420, 424, 425, 426, 428],
        inputs: [
          [0, buildC2S3CHex('right', 225)], // Druid Firestorm
          [0, '0c80138011'], // RightSkillOnLocation -> Firestorm cast
          [0, buildC2S3CHex('right', 276)], // Assassin Death Sentry
          [0, '0c80138011'], // RightSkillOnLocation -> Death Sentry cast
        ],
      },
    ])
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })
    writePlayRecordingManifestAtomic(botDir, {
      recordings: [
        {
          name: 'exp-synthetic',
          frames: 4,
          inputs: 4,
          dllFramesCompared: 1,
          dllMatchingFrames: 1,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-EXP',
          issue: 2100,
        },
      ],
    })

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    const combined = report.tier2.combined

    // Selectable/castable denominators derived directly from MPQ Skills.txt
    expect(combined.skills.classicDenominator).toBe(150)
    expect(combined.skills.classicSelectableDenominator).toBe(127)
    expect(combined.skills.classicCastableDenominator).toBe(107)
    expect(combined.skills.lodDenominator).toBe(210)
    expect(combined.skills.lodSelectableDenominator).toBe(184)
    expect(combined.skills.lodCastableDenominator).toBe(164)
    expect(combined.skills.selectedLodCount).toBe(2)
    expect(combined.skills.castLodCount).toBe(2)
    expect(combined.skills.selectedByClass.dru).toBe(1)
    expect(combined.skills.selectedByClass.ass).toBe(1)
    expect(combined.skills.castByClass.dru).toBe(1)
    expect(combined.skills.castByClass.ass).toBe(1)

    // MonAI resolution from MonStats.AI -> MonAI.txt (144 used across enabled monsters)
    const monAi = combined.monsters.monAi
    expect(monAi.totalMonAiRows).toBe(148)
    expect(monAi.usedDenominator).toBe(144)
    expect(monAi.nonNpcUsedDenominator).toBe(134)
    expect(monAi.expansionDenominator).toBe(REACHABLE_EXPANSION_MONAI_IDS.length)
    expect(monAi.expansionDenominator).toBe(11)
    expect(monAi.expansionCoveredIds).toEqual([...REACHABLE_EXPANSION_MONAI_IDS])
    expect(monAi.expansionCoveredCount).toBe(11)
    expect(monAi.expansionPct).toBe(100)
    expect(monAi.expansionSummonClassesDenominator).toBe(REACHABLE_EXPANSION_SUMMON_CLASS_IDS.length)
    expect(monAi.expansionSummonClassesCoveredCount).toBe(11)

    const md = renderCoverageMarkdownSection(report)
    expect(md).toContain('怪物 AI — `MonAI.txt`')
    expect(md).toContain('11 / 11 (100.00%)')
    expect(md).toContain('可选 2 / 184')
    expect(md).toContain('可施放主动 2 / 164')
  })

  it('excludes passive and aura skills from cast counts when a no-op cast packet is accepted (#2241)', () => {
    const manualDir = makeTempDir('k9-aura-manual-')
    const botDir = makeTempDir('k9-aura-bot-')

    writeGzippedTrace(manualDir, 'pal-aura-click', [
      {
        frame: 3,
        playerAreaId: 103,
        monsterClassIds: [],
        inputs: [
          [0, buildC2S3CHex('left', 112)], // Paladin Blessed Hammer (active)
          [0, '0580138011'], // LeftSkillOnLocation -> counted as cast
          [0, buildC2S3CHex('right', 113)], // Paladin Concentration (aura=1)
          [0, '0d0100000088020000'], // RightSkillOnUnit on aura -> must NOT count as cast
          [0, buildC2S3CHex('left', 9)], // Amazon Critical Strike (passive=1)
          [0, '0580138011'], // must NOT count as cast
        ],
      },
    ])
    writeGzippedTrace(manualDir, 'pal-aura-diverged', [
      {
        frame: 3,
        playerAreaId: 103,
        monsterClassIds: [],
        inputs: [
          [0, buildC2S3CHex('right', 113)],
          [0, '0d0100000088020000'],
        ],
      },
    ])
    writePlayRecordingManifestAtomic(manualDir, {
      recordings: [
        {
          name: 'pal-aura-click',
          frames: 4,
          inputs: 6,
          dllFramesCompared: 1,
          dllMatchingFrames: 1,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          issue: 2241,
        },
        {
          name: 'pal-aura-diverged',
          frames: 4,
          inputs: 2,
          dllFramesCompared: 1,
          dllMatchingFrames: 0,
          dllFirstDivergence: 3,
          dllFirstStateDivergence: null,
          issue: 2242,
        },
      ],
    })
    writePlayRecordingManifestAtomic(botDir, { recordings: [] })

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })

    expect(report.tier2.combined.skills.selectedClassicIds).toEqual([9, 112, 113])
    expect(report.tier2.combined.skills.castClassicIds).toEqual([112])
    expect(report.tier2.combined.skills.castLodIds).toEqual([112])
    expect(report.tier2.combined.skills.castAllIds).toEqual([112])
    expect(report.tier2.combined.skills.castByClass.pal).toBe(1)
    expect(report.tier2.divergedSupplemental.castSkillIdsObserved).toEqual([])
  })

  it('tracks live Functional C2S (rc===0, /82) and Observable F3+ S2C (s2cPre ∪ s2c ∪ s2cPost, /122) protocol coverage (#2101)', () => {
    expect(FUNCTIONAL_C2S_OPCODES_113C).toHaveLength(82)
    expect(MULTIPLAYER_ONLY_C2S_OPCODES_113C).toEqual([0x5d, 0x5e])
    expect(REACHABLE_S2C_OPCODES_113C).toHaveLength(122)
    expect(MULTIPLAYER_ONLY_S2C_OPCODES_113C).toHaveLength(8)

    const manualDir = makeTempDir('k9-proto-manual-')
    const botDir = makeTempDir('k9-proto-bot-')

    // Zero-divergence trace: tests F2 exclusion, rc!==0 exclusion, non-functional C2S exclusion,
    // and OOF S2C union (`s2cPre` + `s2c` + `s2cPost`).
    writeGzippedTrace(botDir, 'proto-ok', [
      {
        frame: 2,
        playerAreaId: 1,
        inputs: [[0, '0100100020']], // F2 must be ignored
        s2cPre: ['590100000003'], // F2 s2cPre must be ignored
        s2c: ['04'], // F2 s2c must be ignored
        s2cPost: ['1800'], // F2 s2cPost must be ignored
      },
      {
        frame: 3,
        playerAreaId: 1,
        inputs: [
          [0, '0300100020'], // C2S 0x03 accepted -> counts
          [3, '3501000000'], // C2S 0x35 rejected (rc=3) -> MUST NOT count
          [0, '2c'], // Non-functional always-reject slot -> MUST NOT count
          [0, '6201000000'], // C2S 0x62 accepted -> counts
        ],
        s2cPre: [`8f${'00'.repeat(32)}`], // OOF pre-frame pong -> counts!
        s2c: ['9b01003804'], // in-frame merc revive cost -> counts!
        s2cPost: ['95000000000000000000000000', '1f0e00000100'], // OOF post-frame -> counts!
      },
    ])
    // Diverged trace: its C2S/S2C MUST be excluded from verified combined coverage!
    writeGzippedTrace(botDir, 'proto-div', [
      {
        frame: 3,
        playerAreaId: 1,
        inputs: [[0, '41']],
        s2c: ['8e0100'],
      },
    ])

    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })
    writePlayRecordingManifestAtomic(botDir, {
      recordings: [
        {
          name: 'proto-ok',
          frames: 4,
          inputs: 4,
          dllFramesCompared: 1,
          dllMatchingFrames: 1,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-CORE',
          issue: 2101,
        },
        {
          name: 'proto-div',
          frames: 4,
          inputs: 1,
          dllFramesCompared: 1,
          dllMatchingFrames: 0,
          dllFirstDivergence: 3,
          dllFirstStateDivergence: null,
          outcome: 'diverged',
          group: 'K9-CORE',
          issue: 2101,
        },
      ],
    })

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    const proto = report.tier2.combined.protocol
    expect(proto.c2sFunctionalDenominator).toBe(82)
    expect(proto.c2sSinglePlayerDenominator).toBe(80)
    expect(proto.c2sFunctionalCoveredOpcodes).toEqual([0x03, 0x62])
    expect(proto.c2sFunctionalCoveredCount).toBe(2)
    expect(proto.c2sSinglePlayerCoveredCount).toBe(2)
    expect(proto.c2sFunctionalMissingOpcodes).toHaveLength(80)
    expect(proto.c2sFunctionalMissingOpcodes).toContain(0x35)
    expect(proto.c2sFunctionalMissingOpcodes).toContain(0x41)

    expect(proto.s2cReachableDenominator).toBe(122)
    expect(proto.s2cSinglePlayerDenominator).toBe(114)
    expect(proto.s2cReachableCoveredOpcodes).toEqual([0x1f, 0x8f, 0x95, 0x9b])
    expect(proto.s2cReachableCoveredCount).toBe(4)
    expect(proto.s2cSinglePlayerCoveredCount).toBe(4)

    const md = renderCoverageMarkdownSection(report)
    expect(md).toContain('协议 — 功能 C2S 封包')
    expect(md).toContain('2 / 82 (2.44%)')
    expect(md).toContain('协议 — 可观测 F3+ S2C 封包')
    expect(md).toContain('4 / 122 (3.28%)')
    expect(md).toContain('协议封包覆盖明细（零分歧 F3+）')
  })

  it('[#2103] aggregates Difficulty & /players coverage matrix from zero-divergence F3+ traces + bundle scenarios and excludes diverged traces', () => {
    const tmp = makeTempDir('k9-diff-metrics-')
    const manualDir = join(tmp, 'manual')
    const botDir = join(tmp, 'bot')
    mkdirSync(manualDir, { recursive: true })
    mkdirSync(botDir, { recursive: true })

    const dummyD2sBase64 = readFileSync(
      'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s',
    ).toString('base64')
    // Helper to write both .d2play.json bundle (with difficulty & playersX) and .dll-trace.ndjson.gz.
    const writeBundleAndTrace = (
      dir: string,
      name: string,
      difficulty: 0 | 1 | 2,
      playersX: number,
      frames: readonly {
        readonly frame: number
        readonly playerAreaId: number
        readonly monsterClassIds?: readonly number[]
      }[],
    ) => {
      writeGzippedTrace(dir, name, frames)
      writeFileSync(
        join(dir, `${name}.d2play.json`),
        JSON.stringify({
          d2sBase64: dummyD2sBase64,
          scenario: { difficulty, playersX },
        }),
        'utf8',
      )
    }

    // Normal d=0 playersX=4 (zero-div): L2 with Fallen (19) & town NPC (148, excluded!).
    writeBundleAndTrace(botDir, 'diff-n-p4', 0, 4, [
      { frame: 3, playerAreaId: 2, monsterClassIds: [19, 148] },
      { frame: 4, playerAreaId: 2, monsterClassIds: [19] },
    ])
    // Normal d=0 playersX=8 (zero-div): L3 with Zombie (0).
    writeBundleAndTrace(botDir, 'diff-n-p8', 0, 8, [
      { frame: 3, playerAreaId: 3, monsterClassIds: [0] },
    ])
    // Nightmare d=1 playersX=1 (zero-div): L2 with Fallen (19) & Skeleton (1).
    writeBundleAndTrace(botDir, 'diff-nm-p1', 1, 1, [
      { frame: 3, playerAreaId: 2, monsterClassIds: [19, 1] },
      { frame: 4, playerAreaId: 2, monsterClassIds: [1] },
      { frame: 5, playerAreaId: 2, monsterClassIds: [1] },
    ])
    // Pick an actual `enabled=0` non-NPC monster ID from 1.13c MonStats.txt to verify per-difficulty
    // monster counts exclude non-enabled classes identically to the cross-difficulty Total row (#2103 MINOR-4).
    let disabledNonNpcId = -1
    for (let cid = 0; cid < 734; cid++) {
      if (
        !extracted.townNpcClassIdSet.has(cid) &&
        !extracted.globalEnabledNonNpcMonsterIdSet.has(cid)
      ) {
        disabledNonNpcId = cid
        break
      }
    }
    expect(disabledNonNpcId).toBeGreaterThanOrEqual(0)

    // Hell d=2 playersX=1 (zero-div): L109 with Guest monster (575) + disabled non-NPC class (excluded!).
    writeBundleAndTrace(botDir, 'diff-h-p1', 2, 1, [
      { frame: 3, playerAreaId: 109, monsterClassIds: [575, disabledNonNpcId] },
    ])
    // Hell d=2 playersX=7 (DIVERGED!): must be excluded completely from verified difficulty/players matrix!
    writeBundleAndTrace(botDir, 'diff-h-div', 2, 7, [
      { frame: 3, playerAreaId: 132, monsterClassIds: [544] },
    ])

    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })
    writePlayRecordingManifestAtomic(botDir, {
      recordings: [
        {
          name: 'diff-n-p4',
          frames: 5,
          inputs: 1,
          dllFramesCompared: 2,
          dllMatchingFrames: 2,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-DIFF',
          issue: 2103,
        },
        {
          name: 'diff-n-p8',
          frames: 4,
          inputs: 1,
          dllFramesCompared: 1,
          dllMatchingFrames: 1,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-DIFF',
          issue: 2103,
        },
        {
          name: 'diff-nm-p1',
          frames: 6,
          inputs: 1,
          dllFramesCompared: 3,
          dllMatchingFrames: 3,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-DIFF',
          issue: 2103,
        },
        {
          name: 'diff-h-p1',
          frames: 4,
          inputs: 1,
          dllFramesCompared: 1,
          dllMatchingFrames: 1,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-DIFF',
          issue: 2103,
        },
        {
          name: 'diff-h-div',
          frames: 4,
          inputs: 1,
          dllFramesCompared: 1,
          dllMatchingFrames: 0,
          dllFirstDivergence: 3,
          dllFirstStateDivergence: null,
          outcome: 'diverged',
          group: 'K9-DIFF',
          issue: 2103,
        },
      ],
    })

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })

    const dp = report.tier2.combined.difficultyPlayers
    expect(dp.exercisedPlayersX).toEqual([1, 4, 8])
    expect(dp.recordingsByPlayersX).toEqual({ 1: 2, 4: 1, 8: 1 })
    expect(dp.byDifficulty[0]).toMatchObject({
      difficulty: 0,
      label: 'Normal (d=0)',
      recordingCount: 2,
      framesScanned: 3,
      observedLevelCount: 2,
      observedNonNpcMonsterCount: 2,
      exercisedPlayersX: [4, 8],
    })
    expect(dp.byDifficulty[1]).toMatchObject({
      difficulty: 1,
      label: 'Nightmare (d=1)',
      recordingCount: 1,
      framesScanned: 3,
      observedLevelCount: 1,
      observedNonNpcMonsterCount: 2,
      exercisedPlayersX: [1],
    })
    expect(dp.byDifficulty[2]).toMatchObject({
      difficulty: 2,
      label: 'Hell (d=2)',
      recordingCount: 1,
      framesScanned: 1,
      observedLevelCount: 1,
      observedNonNpcMonsterCount: 1,
      exercisedPlayersX: [1],
    })

    // Direct helper unit check: empty input produces 3 zeroed difficulty rows.
    const emptyDp = computeDifficultyPlayersCoverage(
      [],
      new Set([148]),
      extracted.globalEnabledNonNpcMonsterIdSet,
    )
    expect(emptyDp.exercisedPlayersX).toEqual([])
    expect(emptyDp.byDifficulty.map((r) => r.recordingCount)).toEqual([0, 0, 0])
    expect(dp.byDifficulty[2].observedNonNpcMonsterIds).toEqual([575])
    expect(dp.byDifficulty[2].observedNonNpcMonsterIds).not.toContain(disabledNonNpcId)

    const md = renderCoverageMarkdownSection(report)
    expect(md).toContain('难度与 `/players` 覆盖矩阵（Manual ∪ Bot，零分歧 F3+）')
    expect(md).toContain('| Normal (d=0) | 2 | 3 | 2 | 2 | `4`, `8` |')
    expect(md).toContain('| Nightmare (d=1) | 1 | 3 | 1 | 2 | `1` |')
    expect(md).toContain('| Hell (d=2) | 1 | 1 | 1 | 1 | `1` |')
    expect(md).toContain('`/players 1` (2)、`/players 4` (1)、`/players 8` (1)')
  })

  it('excludes proven deprecated/client-only/unreachable monsters (112), NPCs (8), and MonAIs (8) from effective denominators and lists them separately (#2122..#2125)', () => {
    // 1. Groups are disjoint, sorted, backed by on-disk kb/ proofs, and strictly match enabled/npc flags.
    const seen = new Set<number>()
    const groupKeyById = new Map<number, string>()
    const repoRoot = resolve(dirname(DEFAULT_COVERAGE_DOC_PATH), '../..')
    for (const grp of DEPRECATED_NON_NPC_MONSTER_GROUPS_113C) {
      expect(existsSync(join(repoRoot, grp.proof)), `missing proof ${grp.proof}`).toBe(true)
      for (const id of grp.ids) {
        expect(seen.has(id), `duplicate deprecated monster id ${id}`).toBe(false)
        seen.add(id)
        groupKeyById.set(id, grp.key)
        expect(
          extracted.globalEnabledNonNpcMonsterIdSet.has(id),
          `deprecated id ${id} must be an enabled non-NPC MonStats row`,
        ).toBe(true)
      }
    }
    expect(DEPRECATED_NON_NPC_MONSTER_CLASS_IDS_113C).toHaveLength(112)
    expect(seen.size).toBe(112)

    const critterGroup = DEPRECATED_NON_NPC_MONSTER_GROUPS_113C.find(
      (g) => g.key === 'C_client_only_critters',
    )
    expect(critterGroup?.ids).toEqual([
      149, 151, 157, 158, 159, 227, 268, 269, 283, 318, 319, 320, 339, 556,
    ])
    expect(critterGroup?.proof).toBe('kb/monsters/d2game-client-only-critters-113c.md')

    const dynTransformGroup = DEPRECATED_NON_NPC_MONSTER_GROUPS_113C.find(
      (g) => g.key === 'H_unreachable_dynamic_transforms',
    )
    expect(dynTransformGroup?.ids).toEqual([467, 551, 553, 566])
    expect(dynTransformGroup?.proof).toBe(
      'kb/monsters/d2game-unreachable-dynamic-monsters-467-551-553-566-113c.md',
    )

    const presetFlag1Group = DEPRECATED_NON_NPC_MONSTER_GROUPS_113C.find(
      (g) => g.key === 'I_disabled_ds1_preset_flag1',
    )
    expect(presetFlag1Group?.ids).toEqual([574])
    expect(presetFlag1Group?.proof).toBe(
      'kb/monsters/d2game-unreachable-presets-537-539-574-113c.md',
    )

    expect(DEPRECATED_NPC_MONSTER_CLASS_IDS_113C).toEqual([
      185, 272, 377, 378, 537, 538, 539,
    ])
    for (const npcId of DEPRECATED_NPC_MONSTER_CLASS_IDS_113C) {
      expect(seen.has(npcId), `NPC id ${npcId} must be disjoint from non-NPC exclusions`).toBe(false)
      const row = extracted.monsterByHcIdx.get(npcId)
      expect(row?.enabled).toBe(true)
      expect(row?.npc).toBe(true)
    }

    // 2. Scoped zero-MPQ-ref invariant per exclusion group key:
    //    - D1..G & I_disabled_ds1_preset_flag1 (574): 0 refs in ALL Levels.txt cols
    //      (mon/nmon/umon/cmon/smon), SuperUniques, Skills(summon), Hireling.
    //    - C_client_only_critters: 0 refs in mon/nmon/umon/smon, SuperUniques, Skills(summon), Hireling;
    //      may ONLY appear in client-only Levels.txt cmon1..4 (+0xCC..+0xD2, D2Client:0x6FAC8370).
    //    - H_unreachable_dynamic_transforms (467, 551, 553, 566): 0 refs in Levels.txt (all cols),
    //      SuperUniques, Hireling; ONLY 551:painworm1 may appear in Skills.txt summon (Skill #300
    //      Impregnate, passed into D2Common.#10581 which advances by MonLvl1Ex+1 to 552/554/555).
    //    - Excluded NPCs (incl. 537..539): 0 refs in Levels.txt (all cols), SuperUniques, Skills(summon), Hireling.
    const archives = getSharedMountedArchives(DEFAULT_NODE_MPQ_DIR)
    const levels = parseTable(archives.readText('data\\global\\excel\\Levels.txt'))
    const superUniques = parseTable(archives.readText('data\\global\\excel\\SuperUniques.txt'))
    const skills = parseTable(archives.readText('data\\global\\excel\\Skills.txt'))
    const hireling = parseTable(archives.readText('data\\global\\excel\\Hireling.txt'))
    const depIdByName = new Map<string, number>()
    for (const id of [
      ...DEPRECATED_NON_NPC_MONSTER_CLASS_IDS_113C,
      ...DEPRECATED_NPC_MONSTER_CLASS_IDS_113C,
    ]) {
      const row = extracted.monsterByHcIdx.get(id)
      if (row) depIdByName.set(row.id.toLowerCase(), id)
    }
    const allDepIds = new Set<number>([
      ...DEPRECATED_NON_NPC_MONSTER_CLASS_IDS_113C,
      ...DEPRECATED_NPC_MONSTER_CLASS_IDS_113C,
    ])
    const cmonCritterIdsSeen = new Set<number>()
    for (const r of levels.rows) {
      if (numberCell(r, 'Id', 0) <= 0) continue
      for (const [prefix, max] of [
        ['mon', 10],
        ['nmon', 10],
        ['umon', 10],
        ['cmon', 4],
        ['smon', 4],
      ] as const) {
        for (let i = 1; i <= max; i++) {
          const name = textCell(r, `${prefix}${i}`).trim().toLowerCase()
          const hitId = depIdByName.get(name)
          if (hitId === undefined) continue
          const grpKey = groupKeyById.get(hitId)
          if (prefix === 'cmon' && grpKey === 'C_client_only_critters') {
            cmonCritterIdsSeen.add(hitId)
            continue
          }
          expect(
            false,
            `Levels.txt ${prefix}${i}=${name} (id=${hitId}, group=${String(grpKey ?? 'NPC')}) is active`,
          ).toBe(true)
        }
      }
    }
    expect([...cmonCritterIdsSeen].sort((a, b) => a - b)).toEqual([
      149, 151, 159, 268, 269, 283, 318, 319, 339, 556,
    ])
    for (const r of superUniques.rows) {
      const cls = textCell(r, 'Class').trim().toLowerCase()
      expect(depIdByName.has(cls), `SuperUniques.txt Class=${cls} is active`).toBe(false)
    }
    const skillSummonAllowedHits: string[] = []
    for (const r of skills.rows) {
      const sum = textCell(r, 'summon').trim().toLowerCase()
      const hitId = depIdByName.get(sum)
      if (hitId === undefined) continue
      const skillName = textCell(r, 'skill').trim()
      if (
        hitId === 551 &&
        groupKeyById.get(hitId) === 'H_unreachable_dynamic_transforms' &&
        skillName === 'Impregnate'
      ) {
        skillSummonAllowedHits.push(`${skillName}:${sum}`)
        continue
      }
      expect(
        false,
        `Skills.txt skill=${skillName} summon=${sum} (id=${hitId}, group=${String(groupKeyById.get(hitId) ?? 'NPC')}) is active`,
      ).toBe(true)
    }
    expect(skillSummonAllowedHits).toEqual(['Impregnate:painworm1'])
    for (const r of hireling.rows) {
      const cls = numberCell(r, 'Class', -1)
      expect(allDepIds.has(cls), `Hireling.txt Class=${cls} is active`).toBe(false)
    }

    // 3. Synthetic trace: active monster (5:zombie1), town NPC (148:akara -> 32:Npc), and
    //    ambient NPC (270:rogue2 -> MonAI 60:GoodNpcRanged) count in effective 532/137/128;
    //    unexpectedly observed deprecated monster (313:quillbear1 -> MonAI 75:QuillMother)
    //    and deprecated NPC (272:rogue3 -> MonAI 62:TownRogue) are flagged in *ObservedIds
    //    without inflating effective reachable counts.
    const manualDir = makeTempDir('dep-excl-manual-')
    const botDir = makeTempDir('dep-excl-bot-')
    writeGzippedTrace(botDir, 'dep-check', [
      {
        frame: 3,
        playerAreaId: 2,
        monsterClassIds: [
          5,   // zombie1 (reachable non-NPC -> MonAI Zombie)
          148, // akara (reachable town NPC -> MonAI 32:Npc)
          270, // rogue2 (reachable Act 1 ambient NPC -> MonAI 60:GoodNpcRanged)
          313, // quillbear1 (deprecated non-NPC -> MonAI 75:QuillMother)
          272, // rogue3 (deprecated NPC -> MonAI 62:TownRogue)
        ],
      },
    ])
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })
    writePlayRecordingManifestAtomic(botDir, {
      recordings: [
        {
          name: 'dep-check',
          frames: 4,
          inputs: 0,
          dllFramesCompared: 1,
          dllMatchingFrames: 1,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'T2-DEP',
          issue: 2122,
        },
      ],
    })

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    const mon = report.tier2.combined.monsters
    expect(mon.globalEnabledNonNpcDenominator).toBe(644)
    expect(mon.deprecatedNonNpcCount).toBe(112)
    expect(mon.globalReachableNonNpcDenominator).toBe(532)
    expect(mon.globalReachableNonNpcCoveredIds).toEqual([5])
    expect(mon.globalReachableNonNpcCoveredCount).toBe(1)
    expect(mon.globalReachableNonNpcPct).toBe(0.19)
    expect(mon.globalReachableNonNpcMissingIds).toHaveLength(531)
    expect(mon.deprecatedNonNpcIds).toContain(149)
    expect(mon.deprecatedNonNpcIds).toContain(159)
    for (const hid of [467, 551, 553, 566]) {
      expect(mon.deprecatedNonNpcIds).toContain(hid)
      expect(mon.globalReachableNonNpcMissingIds).not.toContain(hid)
    }
    expect(mon.deprecatedNonNpcIds).toContain(574)
    expect(mon.globalReachableNonNpcMissingIds).not.toContain(149)
    expect(mon.globalReachableNonNpcMissingIds).not.toContain(159)
    expect(mon.globalReachableNonNpcMissingIds).not.toContain(574)
    expect(mon.deprecatedNonNpcObservedIds).toEqual([313])
    expect(mon.deprecatedNpcObservedIds).toEqual([272])

    // 4. Client-only critters (149, 159), unreachable dynamic transforms (467, 551, 553, 566),
    //    DS1 dwFlags=1 preset (574:worldstoneeffect), and parse-time-remapped NPC statue
    //    (537:ancientstatue1 -> MonAI 132:AncientStatue) all fail closed.
    const extraBotDir = makeTempDir('dep-critter-preset-bot-')
    writeGzippedTrace(extraBotDir, 'critter-preset-check', [
      { frame: 3, playerAreaId: 1, monsterClassIds: [5, 149, 159, 467, 551, 553, 566, 574, 537] },
    ])
    writePlayRecordingManifestAtomic(extraBotDir, {
      recordings: [
        {
          name: 'critter-preset-check',
          frames: 4,
          inputs: 0,
          dllFramesCompared: 1,
          dllMatchingFrames: 1,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'T2-DEP',
          issue: 2123,
        },
      ],
    })
    const extraReport = computeParityMetrics({
      manualDir,
      botDir: extraBotDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    expect(extraReport.tier2.combined.monsters.globalReachableNonNpcCoveredCount).toBe(1)
    expect(extraReport.tier2.combined.monsters.deprecatedNonNpcObservedIds).toEqual([
      149, 159, 467, 551, 553, 566, 574,
    ])
    expect(extraReport.tier2.combined.monsters.deprecatedNpcObservedIds).toEqual([537])
    expect(extraReport.tier2.combined.monsters.monAi.deprecatedObservedIds).toEqual([132])
    expect(extraReport.tier2.combined.monsters.monAi.reachableMissingIds).not.toContain(132)
    // 5:zombie1 -> Zombie, 149/159/574 -> Idle, 467 -> SuicideMinion, 551/553 -> PainWorm,
    // 566 -> BaalTentacle (all 5 shared with live monsters -> reachable=5), while
    // 537:ancientstatue1 -> 132:AncientStatue is excluded from reachable (coveredCount=6, reachable=5).
    expect(extraReport.tier2.combined.monsters.monAi.coveredCount).toBe(6)
    expect(extraReport.tier2.combined.monsters.monAi.reachableCoveredCount).toBe(5)

    const ai = mon.monAi
    expect(ai.usedDenominator).toBe(144)
    expect(ai.deprecatedIds).toEqual([...DEPRECATED_MONAI_IDS_113C])
    expect(ai.deprecatedCount).toBe(7)
    expect(ai.reachableDenominator).toBe(137)
    expect(ai.reachableCoveredCount).toBe(3) // Zombie + Npc + GoodNpcRanged (excl. QuillMother & TownRogue)
    expect(ai.deprecatedObservedIds).toEqual([62, 75])
    expect(ai.nonNpcUsedDenominator).toBe(134)
    expect(ai.nonNpcReachableDenominator).toBe(128)
    expect(ai.nonNpcReachableCoveredCount).toBe(1) // Zombie only
    expect(ai.nonNpcDeprecatedIds).toEqual([75, 82, 87, 88, 103])
    expect(ai.nonNpcNpcOnlyAfterExclusionIds).toEqual([32])
    expect(ai.unreferencedIds).toEqual([0, 46, 83, 143])

    const liveSpReachable = readScenarioUnreachedSpReachableCount()
    const md = renderCoverageMarkdownSection(report)
    expect(md).toContain('怪物类 — 全局有效非 NPC（不含废弃）')
    expect(md).toContain('1 / 532 (0.19%)')
    expect(md).toContain('3 / 137 (2.19%)')
    expect(md).toContain('已排除废弃 / 不可达类审计（另列，不计入总百分比）')
    expect(md).toContain('C. 客户端环境小动物 / 零引用小动物')
    expect(md).toContain('H. 不可达动态派生变体')
    expect(md).toContain('I. DS1 `dwFlags=1` 永久禁用预设')
    expect(md).toContain('kb/monsters/d2game-client-only-critters-113c.md')
    expect(md).toContain('kb/monsters/d2game-unreachable-dynamic-monsters-467-551-553-566-113c.md')
    expect(md).toContain('kb/monsters/d2game-unreachable-presets-537-539-574-113c.md')
    expect(md).toContain('`D1..G`（93 类）')
    expect(md).toContain('`537..539`')
    expect(md).toContain('UNIT_OBJECT 476..474')
    expect(md).not.toContain('废弃 NPC 行（`npc=1`，0 DS1）')
    expect(md).toContain('#2122/#2123')
    expect(md).not.toContain('见 #2122/#2123/#2124')
    expect(md).not.toContain('#2124 C 类 14')
    expect(md).toContain('#2125')
    expect(md).toContain(`Tier 3 单人可达未覆盖函数（\`${liveSpReachable.toLocaleString('en-US')}\`）追踪见 #2126`)
    expect(ai.reachableMissingIds).not.toContain(75)
    expect(ai.reachableMissingIds).not.toContain(62)
    expect(ai.reachableMissingIds).not.toContain(60)
    expect(ai.reachableMissingIds).not.toContain(132)

    // 5. Dynamic spReachableCount reading from scenario-unreached.json + zero-missing monster & MonAI prose.
    const tmpUnreached = join(makeTempDir('sp-unreached-'), 'scenario-unreached.json')
    writeFileSync(tmpUnreached, JSON.stringify({ spReachableCount: 412 }), 'utf8')
    const zeroMissingReport = {
      ...report,
      tier2: {
        ...report.tier2,
        combined: {
          ...report.tier2.combined,
          monsters: {
            ...mon,
            globalReachableNonNpcMissingIds: [],
            monAi: {
              ...ai,
              reachableCoveredCount: 137,
              reachablePct: 100,
              reachableMissingIds: [],
              reachableMissingNames: [],
            },
          },
        },
      },
    }
    const zeroMd = renderCoverageMarkdownSection(zeroMissingReport, {
      scenarioUnreachedPath: tmpUnreached,
    })
    expect(zeroMd).toContain('活跃未覆盖 0（#2122/#2123/#2124 全部闭环）')
    expect(zeroMd).toContain('活跃未覆盖 0；#2125 已清零')
    expect(zeroMd).not.toContain('剩余 0 见 #2125')
    expect(zeroMd).not.toContain('剩余未覆盖：无，追踪见 #2125')
    expect(zeroMd).toContain('Tier 3 单人可达未覆盖函数（`412`）追踪见 #2126')
  })

  it('excludes disassembly-proven protocol opcodes cleanly (C2S 0x22, S2C 0x16/0x06/0x7B/0xAF; 0x6A live-covered), caps effective pct at 100%, verifies proofs/probes, and fails closed in checkK7BaselineInvariants', () => {
    // 1. Group disjointness, subset of raw 82/122 denominators, 0x6A NOT excluded, proofs & probes exist.
    const c2sRawSet = new Set<number>(FUNCTIONAL_C2S_OPCODES_113C)
    const s2cRawSet = new Set<number>(REACHABLE_S2C_OPCODES_113C)
    const mpS2cSet = new Set<number>(MULTIPLAYER_ONLY_S2C_OPCODES_113C)
    const seenC2s = new Set<number>()
    for (const grp of EXCLUDED_C2S_OPCODE_GROUPS_113C) {
      expect(existsSync(resolve(grp.proof)), `missing proof: ${grp.proof}`).toBe(true)
      if (grp.probeFixture !== undefined) {
        expect(existsSync(resolve(grp.probeFixture)), `missing probe: ${grp.probeFixture}`).toBe(
          true,
        )
      }
      for (const op of grp.opcodes) {
        expect(c2sRawSet.has(op), `C2S 0x${op.toString(16)} must be in raw 82`).toBe(true)
        expect(seenC2s.has(op), `duplicate excluded C2S 0x${op.toString(16)}`).toBe(false)
        seenC2s.add(op)
      }
    }
    expect(EXCLUDED_C2S_OPCODES_113C).toEqual([0x22])

    const seenS2c = new Set<number>()
    let saw0x16Probe = false
    for (const grp of EXCLUDED_S2C_F3_OPCODE_GROUPS_113C) {
      expect(existsSync(resolve(grp.proof)), `missing proof: ${grp.proof}`).toBe(true)
      if (grp.probeFixture !== undefined) {
        expect(existsSync(resolve(grp.probeFixture)), `missing probe: ${grp.probeFixture}`).toBe(
          true,
        )
        if (grp.opcodes.includes(0x16)) saw0x16Probe = true
      }
      for (const op of grp.opcodes) {
        expect(s2cRawSet.has(op), `S2C 0x${op.toString(16)} must be in raw 122`).toBe(true)
        expect(mpS2cSet.has(op), `S2C 0x${op.toString(16)} must not overlap MP-only set`).toBe(false)
        expect(seenS2c.has(op), `duplicate excluded S2C 0x${op.toString(16)}`).toBe(false)
        seenS2c.add(op)
      }
    }
    expect(saw0x16Probe).toBe(true)
    expect(EXCLUDED_S2C_F3_OPCODES_113C).toEqual([0x06, 0x16, 0x7b, 0xaf])
    // S2C 0x6A is live-covered in k9-t2-s2c-0x6a-block-target and MUST NOT be excluded.
    expect(seenS2c.has(0x6a)).toBe(false)
    // Raw denominators remain completely untouched.
    expect(FUNCTIONAL_C2S_OPCODES_113C).toHaveLength(82)
    expect(REACHABLE_S2C_OPCODES_113C).toHaveLength(122)
    // Also verify every monster exclusion group proof file exists on disk.
    for (const grp of DEPRECATED_NON_NPC_MONSTER_GROUPS_113C) {
      expect(existsSync(resolve(grp.proof)), `missing monster proof: ${grp.proof}`).toBe(true)
    }

    // 2. Strict set-subtraction cap: even if a synthetic trace contains ALL 82 C2S (incl. 0x22)
    //    and ALL 122 S2C (incl. 0x06, 0x16, 0x7B, 0xAF), effective ratios cap strictly at 100%,
    //    and fail-closed checkK7BaselineInvariants flags both C2S 0x22 and S2C 0x16!
    const toHex = (op: number): string => `${op.toString(16).padStart(2, '0')}00`
    const makeProtoReport = (c2sOps: readonly number[], s2cOps: readonly number[]) => {
      const manualDir = makeTempDir('proto-excl-m-')
      const botDir = makeTempDir('proto-excl-b-')
      writeGzippedTrace(botDir, 'proto-excl-check', [
        {
          frame: 3,
          playerAreaId: 1,
          inputs: c2sOps.map((op) => [0, toHex(op)] as const),
          s2c: s2cOps.map(toHex),
        },
      ])
      writePlayRecordingManifestAtomic(manualDir, { recordings: [] })
      writePlayRecordingManifestAtomic(botDir, {
        recordings: [
          {
            name: 'proto-excl-check',
            frames: 4,
            inputs: c2sOps.length,
            dllFramesCompared: 1,
            dllMatchingFrames: 1,
            dllFirstDivergence: null,
            dllFirstStateDivergence: null,
            outcome: 'zero-divergence',
            group: 'K9-LONG',
            issue: 2101,
          },
        ],
      })
      return computeParityMetrics({
        manualDir,
        botDir,
        extractedData: extracted,
        catalog,
        dllCoverageOverride: makePassingDllCoverage(),
      })
    }

    const fullReport = makeProtoReport(FUNCTIONAL_C2S_OPCODES_113C, REACHABLE_S2C_OPCODES_113C)
    const fp = fullReport.tier2.combined.protocol
    expect(fp.c2sFunctionalCoveredCount).toBe(82)
    expect(fp.c2sFunctionalDenominator).toBe(82)
    expect(fp.c2sExcludedOpcodes).toEqual([0x22])
    expect(fp.c2sExcludedObservedOpcodes).toEqual([0x22])
    expect(fp.c2sEffectiveCoveredCount).toBe(81)
    expect(fp.c2sEffectiveDenominator).toBe(81)
    expect(fp.c2sEffectivePct).toBe(100)
    expect(fp.c2sEffectiveMissingOpcodes).toEqual([])
    expect(fp.c2sSinglePlayerEffectiveCoveredCount).toBe(79)
    expect(fp.c2sSinglePlayerEffectiveDenominator).toBe(79)
    expect(fp.c2sSinglePlayerEffectivePct).toBe(100)
    expect(fp.c2sSinglePlayerEffectiveMissingOpcodes).toEqual([])

    expect(fp.s2cReachableCoveredCount).toBe(122)
    expect(fp.s2cReachableDenominator).toBe(122)
    expect(fp.s2cSinglePlayerDenominator).toBe(114)
    expect(fp.s2cExcludedF3Opcodes).toEqual([0x06, 0x16, 0x7b, 0xaf])
    expect(fp.s2cExcludedF3ObservedOpcodes).toEqual([0x06, 0x16, 0x7b, 0xaf])
    expect(fp.s2cStrictlyUnreachableObservedOpcodes).toEqual([0x16])
    expect(fp.s2cEffectiveF3CoveredCount).toBe(118)
    expect(fp.s2cEffectiveF3Denominator).toBe(118)
    expect(fp.s2cEffectiveF3Pct).toBe(100)
    expect(fp.s2cEffectiveF3MissingOpcodes).toEqual([])
    expect(fp.s2cSinglePlayerEffectiveF3CoveredCount).toBe(110)
    expect(fp.s2cSinglePlayerEffectiveF3Denominator).toBe(110)
    expect(fp.s2cSinglePlayerEffectiveF3Pct).toBe(100)
    expect(fp.s2cSinglePlayerEffectiveF3MissingOpcodes).toEqual([])

    const fullViol = checkK7BaselineInvariants(fullReport, {
      manualManifest: { recordings: [] },
      botManifest: { recordings: [] },
      botBaselineCellIds: [],
    }).violations
    expect(fullViol.some((v) => v.includes('Excluded functional C2S') && v.includes('0x22'))).toBe(
      true,
    )
    expect(
      fullViol.some(
        (v) => v.includes('Excluded strictly-unreachable/special-config S2C') && v.includes('0x16'),
      ),
    ).toBe(true)

    // 3. Clean SP-complete synthetic trace (81 C2S, 116 S2C missing only MP-only 0x10/0x5C + 4 excl):
    //    no protocol fail-closed violations, exact effective & raw markdown rendering.
    const cleanC2s = FUNCTIONAL_C2S_OPCODES_113C.filter((op) => op !== 0x22)
    const cleanS2c = REACHABLE_S2C_OPCODES_113C.filter(
      (op) => !seenS2c.has(op) && op !== 0x10 && op !== 0x5c,
    )
    const cleanReport = makeProtoReport(cleanC2s, cleanS2c)
    const cp = cleanReport.tier2.combined.protocol
    expect(cp.c2sExcludedObservedOpcodes).toEqual([])
    expect(cp.s2cExcludedF3ObservedOpcodes).toEqual([])
    expect(cp.s2cStrictlyUnreachableObservedOpcodes).toEqual([])
    expect(cp.c2sEffectiveCoveredCount).toBe(81)
    expect(cp.c2sEffectivePct).toBe(100)
    expect(cp.c2sSinglePlayerEffectiveCoveredCount).toBe(79)
    expect(cp.c2sSinglePlayerEffectivePct).toBe(100)
    expect(cp.s2cEffectiveF3CoveredCount).toBe(116)
    expect(cp.s2cEffectiveF3Denominator).toBe(118)
    expect(cp.s2cEffectiveF3Pct).toBe(98.31)
    expect(cp.s2cEffectiveF3MissingOpcodes).toEqual([0x10, 0x5c])
    expect(cp.s2cSinglePlayerEffectiveF3CoveredCount).toBe(110)
    expect(cp.s2cSinglePlayerEffectiveF3Denominator).toBe(110)
    expect(cp.s2cSinglePlayerEffectiveF3Pct).toBe(100)
    expect(cp.s2cSinglePlayerEffectiveF3MissingOpcodes).toEqual([])

    const cleanViol = checkK7BaselineInvariants(cleanReport, {
      manualManifest: { recordings: [] },
      botManifest: { recordings: [] },
      botBaselineCellIds: [],
    }).violations
    expect(cleanViol.some((v) => v.includes('Excluded functional C2S'))).toBe(false)
    expect(cleanViol.some((v) => v.includes('Excluded strictly-unreachable/special-config'))).toBe(
      false,
    )

    // 4. Out-of-window opcodes (0x06/0x7B/0xAF) alone never inflate effective and do not trigger
    //    strictly-unreachable/special-config violation; C2S 0x22 & S2C 0x16 individually fail closed.
    const oowReport = makeProtoReport([0x01], [0x06, 0x7b, 0xaf])
    expect(oowReport.tier2.combined.protocol.s2cEffectiveF3CoveredCount).toBe(0)
    expect(oowReport.tier2.combined.protocol.s2cExcludedF3ObservedOpcodes).toEqual([0x06, 0x7b, 0xaf])
    expect(oowReport.tier2.combined.protocol.s2cStrictlyUnreachableObservedOpcodes).toEqual([])

    // 5. Rendered markdown shows effective 81/81, 110/110, 116/118, preserves raw 81/82, 110/114,
    //    116/122, and includes the dedicated excluded-protocol-opcodes audit table + 0x16 probe.
    const md = renderCoverageMarkdownSection(cleanReport)
    expect(md).toContain('81 / 81 (100.00%)')
    expect(md).toContain('79 / 79 (100.00%)')
    expect(md).toContain('81 / 82 (98.78%)')
    expect(md).toContain('110 / 110 (100.00%)')
    expect(md).toContain('110 / 114 (96.49%)')
    expect(md).toContain('116 / 118 (98.31%)')
    expect(md).toContain('116 / 122 (95.08%)')
    expect(md).toContain('已排除 / 分类协议操作码审计')
    expect(md).toContain('kb/network/d2game-unreachable-and-oow-protocol-opcodes-113c.md')
    expect(md).toContain('tests/fixtures/oracle/play/probes/playerpos-town-walk.dll-trace.ndjson.gz')
    expect(md).toContain('0x10, 0x5C')
  })
})

// ============================================================================
// 7. [#2218] Per-Difficulty Depth Coverage, Anti-Corpse MP & Anti-Regression Gate
// ============================================================================

describe('[#2218] Per-Difficulty Depth Coverage, Anti-Corpse Multi-Client Detection & Depth Gate', () => {
  const sampleD2sBase64 = readFileSync(
    'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s',
  ).toString('base64')

  function writeBundleAndTrace(
    dir: string,
    name: string,
    opts: {
      readonly difficulty: 0 | 1 | 2
      readonly playersX?: number
      readonly clientCount?: number
      readonly headerClients?: number
      readonly frames: readonly SyntheticFrame[]
    },
  ): void {
    writeGzippedTrace(
      dir,
      name,
      opts.frames,
      opts.headerClients !== undefined ? { clients: opts.headerClients } : undefined,
    )
    const scenario: Record<string, unknown> = {
      difficulty: opts.difficulty,
      playersX: opts.playersX ?? 1,
    }
    if (opts.clientCount !== undefined && opts.clientCount >= 2) {
      scenario.clients = Array.from({ length: opts.clientCount }, (_, idx) => ({
        clientId: idx + 1,
        charName: `TestChar${String(idx + 1)}`,
      }))
    }
    writeFileSync(
      join(dir, `${name}.d2play.json`),
      JSON.stringify({ d2sBase64: sampleD2sBase64, scenario }),
      'utf8',
    )
  }

  function* yieldSyntheticLongTraceLines(
    f3FrameCount: number,
    preLockstepFrames: readonly number[] = [1, 2],
  ): Generator<string, void, undefined> {
    yield JSON.stringify({ schema: 'd2oracle/1', source: 'oracle', initSeed: 12345, s2c: true })
    for (const f of preLockstepFrames) {
      yield JSON.stringify({
        frame: f,
        t0: [[1, 4, 5, 5000, 4500, 1, 2, 108]],
        t1: [],
        s2c: [],
      })
    }
    for (let i = 0; i < f3FrameCount; i++) {
      yield `{"frame":${String(3 + i)},"t0":[[1,1,5,5000,4500,1,2,1]],"t1":[],"s2c":[]}`
    }
  }

  it('strictly excludes Hell Ubers L133..L136 from per-difficulty L1..L132 counts while tracking missingNormalPlayableLevelIds', () => {
    const manualDir = makeTempDir('k9-depth-lvl-manual-')
    const botDir = makeTempDir('k9-depth-lvl-bot-')
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })

    writeBundleAndTrace(botDir, 'lvl-normal', {
      difficulty: 0,
      frames: [
        { frame: 3, playerAreaId: 1 },
        { frame: 4, playerAreaId: 2 },
        { frame: 5, playerAreaId: 39 }, // Cow Level IS in L1..L132
      ],
    })
    writeBundleAndTrace(botDir, 'lvl-nm', {
      difficulty: 1,
      frames: [
        { frame: 3, playerAreaId: 1 },
        { frame: 4, playerAreaId: 108 },
        { frame: 5, playerAreaId: 132 }, // Worldstone Chamber boundary (132)
      ],
    })
    writeBundleAndTrace(botDir, 'lvl-hell-ubers', {
      difficulty: 2,
      frames: [
        { frame: 3, playerAreaId: 1 },
        { frame: 4, playerAreaId: 132 },
        { frame: 5, playerAreaId: 133 },
        { frame: 6, playerAreaId: 134 },
        { frame: 7, playerAreaId: 135 },
        { frame: 8, playerAreaId: 136 },
      ],
    })

    writePlayRecordingManifestAtomic(botDir, {
      recordings: [
        {
          name: 'lvl-normal',
          frames: 6,
          inputs: 1,
          dllFramesCompared: 3,
          dllMatchingFrames: 3,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-DIFF',
        },
        {
          name: 'lvl-nm',
          frames: 6,
          inputs: 1,
          dllFramesCompared: 3,
          dllMatchingFrames: 3,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-DIFF',
        },
        {
          name: 'lvl-hell-ubers',
          frames: 9,
          inputs: 1,
          dllFramesCompared: 6,
          dllMatchingFrames: 6,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-DIFF',
        },
      ],
    })

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    const [d0, d1, d2] = report.tier2.combined.difficultyPlayers.byDifficulty

    expect(d0.observedLevelIds).toEqual([1, 2, 39])
    expect(d0.observedNormalPlayableLevelIds).toEqual([1, 2, 39])
    expect(d0.observedNormalPlayableLevelCount).toBe(3)
    expect(d0.missingNormalPlayableLevelIds).toHaveLength(
      GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C - 3,
    )
    expect(d0.missingNormalPlayableLevelIds).not.toContain(1)
    expect(d0.missingNormalPlayableLevelIds).not.toContain(39)

    expect(d1.observedNormalPlayableLevelIds).toEqual([1, 108, 132])
    expect(d1.observedNormalPlayableLevelCount).toBe(3)
    expect(d1.missingNormalPlayableLevelIds).toHaveLength(
      GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C - 3,
    )
    expect(d1.missingNormalPlayableLevelIds).not.toContain(132)

    expect(d2.observedLevelIds).toEqual([1, 132, 133, 134, 135, 136])
    expect(d2.observedLevelCount).toBe(6)
    expect(d2.observedNormalPlayableLevelIds).toEqual([1, 132])
    expect(d2.observedNormalPlayableLevelCount).toBe(2)
    expect(d2.missingNormalPlayableLevelIds).toHaveLength(
      GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C - 2,
    )
    expect(d2.missingNormalPlayableLevelIds[0]).toBe(2)
    expect(d2.missingNormalPlayableLevelIds[d2.missingNormalPlayableLevelIds.length - 1]).toBe(131)
    for (const uber of [133, 134, 135, 136]) {
      expect(d2.observedNormalPlayableLevelIds).not.toContain(uber)
      expect(d2.missingNormalPlayableLevelIds).not.toContain(uber)
    }

    // Uber-only trace must produce 0 normal-playable levels and all 132 missing levels.
    const uberOnlyEv = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 3, playerAreaId: 133 },
        { frame: 4, playerAreaId: 134 },
        { frame: 5, playerAreaId: 135 },
        { frame: 6, playerAreaId: 136 },
      ]),
      'uber-only',
      { difficulty: 2, playersX: 1 },
    )
    const uberOnlyDp = computeDifficultyPlayersCoverage(
      [uberOnlyEv],
      extracted.townNpcClassIdSet,
      extracted.globalEnabledNonNpcMonsterIdSet,
    )
    expect(uberOnlyDp.byDifficulty[2].observedLevelCount).toBe(4)
    expect(uberOnlyDp.byDifficulty[2].observedNormalPlayableLevelIds).toEqual([])
    expect(uberOnlyDp.byDifficulty[2].observedNormalPlayableLevelCount).toBe(0)
    expect(uberOnlyDp.byDifficulty[2].missingNormalPlayableLevelIds).toHaveLength(132)
  })

  it('tracks per-difficulty charClass 0..6 strictly from F3+ t0[1] (ignoring F0..F2, invalid IDs, and spoofed filenames) including multi-client traces', () => {
    const manualDir = makeTempDir('k9-depth-cls-manual-')
    const botDir = makeTempDir('k9-depth-cls-bot-')
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })

    // Filename claims ama/nec/pal/bar/dru/ass; F0..F2 carry classes 0, 4, 5 (MUST be ignored);
    // F3+ carries only class 1 (repeated across frames) plus out-of-range classIds (-1, 7).
    writeBundleAndTrace(botDir, 'spoof-ama-nec-pal-bar-dru-ass-rec1', {
      difficulty: 1,
      frames: [
        { frame: 0, playerAreaId: 1, playerClassIds: [0] },
        { frame: 1, playerAreaId: 1, playerClassIds: [4] },
        { frame: 2, playerAreaId: 1, playerClassIds: [5] },
        {
          frame: 3,
          playerRows: [
            [1, 1, 5, 5000, 4500, 1, 2, 1],
            [2, -1, 5, 5001, 4500, 1, 2, 1],
            [3, 7, 5, 5002, 4500, 1, 2, 1],
          ],
        },
        { frame: 4, playerAreaId: 2, playerClassIds: [1] },
      ],
    })
    // Second NM Sorceress recording -> class 1 reaches 2 recordings.
    writeBundleAndTrace(botDir, 'nm-sor-rec2', {
      difficulty: 1,
      frames: [{ frame: 3, playerAreaId: 2, playerClassIds: [1] }],
    })
    // NM Amazon recording #1 -> class 0 reaches 1.
    writeBundleAndTrace(botDir, 'nm-ama-rec1', {
      difficulty: 1,
      frames: [{ frame: 3, playerAreaId: 2, playerClassIds: [0] }],
    })
    // NM multi-client recording with Amazon (0), Necromancer (2), Assassin (6):
    // brings class 0 -> 2 (>=2), class 2 -> 1, class 6 -> 1.
    writeBundleAndTrace(botDir, 'nm-mp-ama-nec-ass', {
      difficulty: 1,
      clientCount: 3,
      headerClients: 3,
      frames: [
        {
          frame: 3,
          playerAreaId: 2,
          playerClassIds: [0, 2, 6],
          s2cByClient: { '1': ['9500'], '2': ['9500'], '3': ['9500'] },
        },
      ],
    })

    writePlayRecordingManifestAtomic(botDir, {
      recordings: [
        'spoof-ama-nec-pal-bar-dru-ass-rec1',
        'nm-sor-rec2',
        'nm-ama-rec1',
        'nm-mp-ama-nec-ass',
      ].map((name) => ({
        name,
        frames: 5,
        inputs: 1,
        dllFramesCompared: 1,
        dllMatchingFrames: 1,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: 'zero-divergence' as const,
        group: 'K9-DIFF',
      })),
    })

    const spoofEv = extractTraceEvidence(
      buildTraceNdjson([
        { frame: 0, playerAreaId: 1, playerClassIds: [0] },
        { frame: 1, playerAreaId: 1, playerClassIds: [4] },
        { frame: 2, playerAreaId: 1, playerClassIds: [5] },
        { frame: 3, playerAreaId: 1, playerClassIds: [1] },
      ]),
      'spoof-ama-nec-pal-bar-dru-ass',
    )
    expect(spoofEv.observedPlayerClassIds).toEqual([1])

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    const nmRow = report.tier2.combined.difficultyPlayers.byDifficulty[1]
    expect(nmRow.charClassRecordingCounts).toEqual({
      0: 2,
      1: 2,
      2: 1,
      3: 0,
      4: 0,
      5: 0,
      6: 1,
    })
    expect(nmRow.charClassesWithMin2Count).toBe(2)
    expect(nmRow.multiClientRecordingCount).toBe(1)
  })

  it('rejects SP death-corpse multiple t0 unit IDs as multi-client (F2 regression) while accepting authoritative multi-client traces', () => {
    // 1. Standalone extractTraceEvidence: SP corpse trace with uid=1,2,3 in t0, NO clients>=2 header, NO multi-key s2cByClient
    const spCorpseNdjson = buildTraceNdjson([
      {
        frame: 3,
        playerRows: [
          [1, 1, 5, 5000, 4500, 111, 222, 1],
          [2, 1, 17, 5010, 4510, 111, 222, 2], // player corpse 1
          [3, 1, 17, 5020, 4520, 111, 222, 2], // player corpse 2
        ],
        s2c: ['9500'],
      },
      {
        frame: 4,
        playerRows: [
          [1, 1, 5, 5000, 4500, 111, 222, 1],
          [2, 1, 17, 5010, 4510, 111, 222, 2],
          [3, 1, 17, 5020, 4520, 111, 222, 2],
        ],
        s2cByClient: { '1': ['9500'] }, // single-client key only
      },
    ])
    const spCorpseEv = extractTraceEvidence(spCorpseNdjson, 'sp-death-corpse-3-uids', {
      difficulty: 1,
      playersX: 1,
    })
    expect(spCorpseEv.isMultiClientTrace).toBe(false)
    expect(spCorpseEv.observedClientCount).toBe(1)

    // 2. Standalone extractTraceEvidence: explicit clients: 1 header + 3 t0 uids -> still NOT multi-client
    const spExplicit1Ev = extractTraceEvidence(
      buildTraceNdjson(
        [
          {
            frame: 3,
            playerRows: [
              [1, 3, 5, 5000, 4500, 1, 2, 1],
              [2, 3, 17, 5005, 4505, 1, 2, 2],
              [3, 3, 17, 5006, 4506, 1, 2, 2],
            ],
          },
        ],
        { clients: 1 },
      ),
      'sp-header-clients-1',
    )
    expect(spExplicit1Ev.isMultiClientTrace).toBe(false)
    expect(spExplicit1Ev.observedClientCount).toBe(1)

    // 3. Standalone extractTraceEvidence: real multi-client trace (clients: 2 + s2cByClient with 2 keys)
    const mpTraceNdjson = buildTraceNdjson(
      [
        {
          frame: 3,
          playerRows: [
            [1, 1, 5, 5000, 4500, 1, 2, 1],
            [2, 3, 5, 5005, 4505, 1, 2, 1],
          ],
          s2cByClient: { '1': ['9500'], '2': ['9500'] },
        },
      ],
      { clients: 2 },
    )
    const mpEv = extractTraceEvidence(mpTraceNdjson, 'mp-2p-real', {
      difficulty: 1,
      playersX: 1,
      scenarioClientCount: 2,
    })
    expect(mpEv.isMultiClientTrace).toBe(true)
    expect(mpEv.observedClientCount).toBe(2)

    // 4. Additional authoritative boundary cases:
    //    (a) s2cPostByClient with 3 client keys (even without header `clients`) -> multi-client (3)
    const mpViaPostOnly = extractTraceEvidence(
      buildTraceNdjson([
        {
          frame: 3,
          playerAreaId: 1,
          s2cPostByClient: { '1': ['9500'], '2': ['9500'], '3': ['9500'] },
        },
      ]),
      'mp-via-s2cPostByClient',
    )
    expect(mpViaPostOnly.isMultiClientTrace).toBe(true)
    expect(mpViaPostOnly.observedClientCount).toBe(3)

    //    (b) Header `clients: 2` on F2-only trace (`framesScanned === 0`) -> NOT multi-client
    const f2OnlyMp = extractTraceEvidence(
      buildTraceNdjson([{ frame: 2, playerAreaId: 1 }], { clients: 2 }),
      'mp-f2-only',
    )
    expect(f2OnlyMp.framesScanned).toBe(0)
    expect(f2OnlyMp.isMultiClientTrace).toBe(false)
    expect(f2OnlyMp.observedClientCount).toBe(0)

    // 5. End-to-end computeParityMetrics: SP corpse bundle + SP-bundle cross-check yields 0;
    //    adding a real 2P bundle yields multiClientRecordingCount === 1.
    const manualDir = makeTempDir('k9-depth-mp-manual-')
    const botDir = makeTempDir('k9-depth-mp-bot-')
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })

    writeBundleAndTrace(botDir, 'nm-sp-corpse', {
      difficulty: 1,
      frames: [
        {
          frame: 3,
          playerRows: [
            [1, 1, 5, 5000, 4500, 1, 2, 1],
            [2, 1, 17, 5010, 4510, 1, 2, 2],
            [3, 1, 17, 5020, 4520, 1, 2, 2],
          ],
          s2c: ['9500'],
        },
      ],
    })
    // Cross-check: single-client bundle (`scenario.clients` omitted -> scenarioClientCount=1)
    // MUST NOT count as multi-client even if trace header says clients: 2.
    writeBundleAndTrace(botDir, 'nm-sp-bundle-mismatch', {
      difficulty: 1,
      headerClients: 2,
      frames: [
        {
          frame: 3,
          playerAreaId: 1,
          s2cByClient: { '1': ['9500'], '2': ['9500'] },
        },
      ],
    })
    writePlayRecordingManifestAtomic(botDir, {
      recordings: ['nm-sp-corpse', 'nm-sp-bundle-mismatch'].map((name) => ({
        name,
        frames: 4,
        inputs: 1,
        dllFramesCompared: 1,
        dllMatchingFrames: 1,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: 'zero-divergence' as const,
        group: 'K9-DIFF',
      })),
    })

    const spOnlyReport = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    expect(spOnlyReport.tier2.combined.difficultyPlayers.byDifficulty[1].multiClientRecordingCount).toBe(
      0,
    )

    // Add real 2P bundle + trace (`clients: 2`, `s2cByClient` 2 keys, `scenario.clients.length === 2`)
    writeBundleAndTrace(botDir, 'mp-2p-nm-real', {
      difficulty: 1,
      clientCount: 2,
      headerClients: 2,
      frames: [
        {
          frame: 3,
          playerAreaId: 1,
          playerClassIds: [1, 3],
          s2cByClient: { '1': ['9500'], '2': ['9500'] },
        },
      ],
    })
    writePlayRecordingManifestAtomic(botDir, {
      recordings: ['nm-sp-corpse', 'nm-sp-bundle-mismatch', 'mp-2p-nm-real'].map((name) => ({
        name,
        frames: 4,
        inputs: 1,
        dllFramesCompared: 1,
        dllMatchingFrames: 1,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: 'zero-divergence' as const,
        group: name.startsWith('mp-') ? 'MP-WORLD' : 'K9-DIFF',
      })),
    })

    const withMpReport = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    expect(withMpReport.tier2.combined.difficultyPlayers.byDifficulty[1].multiClientRecordingCount).toBe(
      1,
    )
  })

  it('enforces the exact LONG_RECORDING_MIN_FRAMES_113C (45,000 F3+ frames) boundary and maxRecordingFramesScanned', () => {
    expect(LONG_RECORDING_MIN_FRAMES_113C).toBe(45_000)

    // 44,998 F3+ frames + 2 pre-lockstep frames (45,000 total frame rows) MUST NOT qualify.
    const ev44998 = extractTraceEvidence(
      yieldSyntheticLongTraceLines(44_998, [1, 2]),
      'long-44998-plus-2-pre',
      { difficulty: 0, playersX: 1 },
    )
    expect(ev44998.framesScanned).toBe(44_998)
    expect(ev44998.observedPlayerClassIds).toEqual([1]) // F1/F2 class 4 ignored

    // Exact boundary below: 44,999 F3+ frames -> longRecordingCount === 0.
    const ev44999 = extractTraceEvidence(
      yieldSyntheticLongTraceLines(44_999, [1, 2]),
      'long-44999',
      { difficulty: 1, playersX: 1 },
    )
    expect(ev44999.framesScanned).toBe(44_999)

    // Exact boundary at: 45,000 F3+ frames -> longRecordingCount === 1.
    const ev45000 = extractTraceEvidence(
      yieldSyntheticLongTraceLines(45_000, [1, 2]),
      'long-45000',
      { difficulty: 2, playersX: 1 },
    )
    expect(ev45000.framesScanned).toBe(45_000)

    // Second long recording on Hell (`45,050` F3+ frames) to verify maxRecordingFramesScanned & count = 2.
    const ev45050 = extractTraceEvidence(
      yieldSyntheticLongTraceLines(45_050, []),
      'long-45050',
      { difficulty: 2, playersX: 1 },
    )
    expect(ev45050.framesScanned).toBe(45_050)

    const dp = computeDifficultyPlayersCoverage(
      [ev44998, ev44999, ev45000],
      extracted.townNpcClassIdSet,
      extracted.globalEnabledNonNpcMonsterIdSet,
    )
    expect(dp.byDifficulty[0].maxRecordingFramesScanned).toBe(44_998)
    expect(dp.byDifficulty[0].longRecordingCount).toBe(0)
    expect(dp.byDifficulty[1].maxRecordingFramesScanned).toBe(44_999)
    expect(dp.byDifficulty[1].longRecordingCount).toBe(0)
    expect(dp.byDifficulty[2].maxRecordingFramesScanned).toBe(45_000)
    expect(dp.byDifficulty[2].longRecordingCount).toBe(1)

    const dpTwoLong = computeDifficultyPlayersCoverage(
      [ev45000, ev45050],
      extracted.townNpcClassIdSet,
      extracted.globalEnabledNonNpcMonsterIdSet,
    )
    expect(dpTwoLong.byDifficulty[2].maxRecordingFramesScanned).toBe(45_050)
    expect(dpTwoLong.byDifficulty[2].longRecordingCount).toBe(2)
  })

  it('excludes S2C-diverged, state-diverged, and blocked recordings from all per-difficulty depth metrics', () => {
    const manualDir = makeTempDir('k9-depth-excl-manual-')
    const botDir = makeTempDir('k9-depth-excl-bot-')
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })

    // 1. Clean zero-divergence NM recording (L1, class 1, playersX=1, SP, 2 F3+ frames)
    writeBundleAndTrace(botDir, 'nm-clean-baseline', {
      difficulty: 1,
      playersX: 1,
      frames: [
        { frame: 3, playerAreaId: 1, playerClassIds: [1] },
        { frame: 4, playerAreaId: 1, playerClassIds: [1] },
      ],
    })

    // 2. S2C-diverged NM recording: L10/L11, classes 0 & 5, playersX=8, multi-client (2P), 45,000 F3+ frames
    const s2cDivLines: string[] = [
      JSON.stringify({ schema: 'd2oracle/1', source: 'oracle', initSeed: 12345, s2c: true, clients: 2 }),
      JSON.stringify({
        frame: 3,
        t0: [
          [1, 0, 5, 5000, 4500, 1, 2, 10],
          [2, 5, 5, 5005, 4500, 1, 2, 11],
        ],
        t1: [],
        s2c: [],
        s2cByClient: { '1': ['9500'], '2': ['9500'] },
      }),
    ]
    for (let i = 1; i < LONG_RECORDING_MIN_FRAMES_113C; i++) {
      s2cDivLines.push(`{"frame":${String(3 + i)},"t0":[[1,0,5,5000,4500,1,2,10]],"t1":[],"s2c":[]}`)
    }
    writeFileSync(
      join(botDir, 'nm-s2c-diverged.dll-trace.ndjson.gz'),
      gzipSync(Buffer.from(`${s2cDivLines.join('\n')}\n`, 'utf8')),
    )
    writeFileSync(
      join(botDir, 'nm-s2c-diverged.d2play.json'),
      JSON.stringify({
        d2sBase64: sampleD2sBase64,
        scenario: {
          difficulty: 1,
          playersX: 8,
          clients: [
            { clientId: 1, charName: 'DivA' },
            { clientId: 2, charName: 'DivB' },
          ],
        },
      }),
      'utf8',
    )

    // 3. Unit-state-diverged NM recording: L20, class 2, playersX=4, multi-client (2P)
    writeBundleAndTrace(botDir, 'nm-state-diverged', {
      difficulty: 1,
      playersX: 4,
      clientCount: 2,
      headerClients: 2,
      frames: [
        {
          frame: 3,
          playerAreaId: 20,
          playerClassIds: [2, 3],
          s2cByClient: { '1': ['9500'], '2': ['9500'] },
        },
      ],
    })

    // 4. Blocked NM recording (even if a stale bundle/trace exists on disk, outcome==='blocked' MUST be excluded)
    writeBundleAndTrace(botDir, 'nm-blocked-with-trace', {
      difficulty: 1,
      playersX: 7,
      clientCount: 2,
      headerClients: 2,
      frames: [
        {
          frame: 3,
          playerAreaId: 30,
          playerClassIds: [6],
          s2cByClient: { '1': ['9500'], '2': ['9500'] },
        },
      ],
    })
    writePlayRecordingManifestAtomic(botDir, {
      recordings: [
        {
          name: 'nm-clean-baseline',
          frames: 5,
          inputs: 1,
          dllFramesCompared: 2,
          dllMatchingFrames: 2,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-DIFF',
        },
        {
          name: 'nm-s2c-diverged',
          frames: 45_002,
          inputs: 10,
          dllFramesCompared: 45_000,
          dllMatchingFrames: 10,
          dllFirstDivergence: 13,
          dllFirstStateDivergence: null,
          outcome: 'diverged',
          group: 'K9-DIFF',
        },
        {
          name: 'nm-state-diverged',
          frames: 5,
          inputs: 2,
          dllFramesCompared: 1,
          dllMatchingFrames: 1,
          dllFirstDivergence: null,
          dllFirstStateDivergence: 3,
          outcome: 'diverged',
          group: 'K9-DIFF',
        },
        {
          name: 'nm-blocked-with-trace',
          cellId: 'nm-blocked-with-trace',
          frames: 5,
          inputs: 0,
          dllFramesCompared: 0,
          dllMatchingFrames: 0,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'blocked',
          blockedFunction: '0x6FC87210',
          blockedError: 'Synthetic blocked entry with trace',
          group: 'K9-DIFF',
        },
        {
          name: 'nm-blocked-no-trace',
          cellId: 'nm-blocked-no-trace',
          frames: 0,
          inputs: 0,
          dllFramesCompared: 0,
          dllMatchingFrames: 0,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'blocked',
          blockedFunction: '0x6FC87210',
          blockedError: 'Synthetic blocked entry without trace',
          group: 'K9-DIFF',
        },
      ],
    })

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })
    const nmRow = report.tier2.combined.difficultyPlayers.byDifficulty[1]
    expect(nmRow.recordingCount).toBe(1)
    expect(nmRow.observedNormalPlayableLevelIds).toEqual([1])
    expect(nmRow.observedNormalPlayableLevelCount).toBe(1)
    expect(nmRow.exercisedPlayersX).toEqual([1])
    expect(nmRow.charClassRecordingCounts).toEqual({
      0: 0,
      1: 1,
      2: 0,
      3: 0,
      4: 0,
      5: 0,
      6: 0,
    })
    expect(nmRow.charClassesWithMin2Count).toBe(0)
    expect(nmRow.maxRecordingFramesScanned).toBe(2)
    expect(nmRow.longRecordingCount).toBe(0)
    expect(nmRow.multiClientRecordingCount).toBe(0)
  })

  it('enforces fail-closed evaluateDifficultyDepthGate & checkDifficultyDepthGate across every dimension and honors skip: true', () => {
    const manualDir = makeTempDir('k9-depth-gate-manual-')
    const botDir = makeTempDir('k9-depth-gate-bot-')
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })
    writePlayRecordingManifestAtomic(botDir, { recordings: [] })
    const baseReport = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })

    const allNormalLevels = Array.from(
      { length: GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C },
      (_, idx) => idx + 1,
    )
    const fullFloors: Readonly<Record<0 | 1 | 2, DifficultyDepthFloorConfig>> = {
      0: {
        minNormalPlayableLevels: 132,
        requiredPlayersX: [1, 4, 8],
        minRecordingsPerCharClass: { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 },
        minLongRecordings: 1,
        minMultiClientRecordings: 1,
      },
      1: {
        minNormalPlayableLevels: 132,
        requiredPlayersX: [1, 4, 8],
        minRecordingsPerCharClass: { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 },
        minLongRecordings: 1,
        minMultiClientRecordings: 1,
      },
      2: {
        minNormalPlayableLevels: 132,
        requiredPlayersX: [1, 4, 8],
        minRecordingsPerCharClass: { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 },
        minLongRecordings: 1,
        minMultiClientRecordings: 1,
      },
    }

    const makePassingReport = (): ParityMetricsReport => {
      const cloned = JSON.parse(JSON.stringify(baseReport)) as {
        tier2: {
          combined: {
            difficultyPlayers: {
              byDifficulty: [
                Record<string, unknown>,
                Record<string, unknown>,
                Record<string, unknown>,
              ]
            }
          }
        }
      }
      for (const diff of [0, 1, 2] as const) {
        const row = cloned.tier2.combined.difficultyPlayers.byDifficulty[diff]
        row.observedLevelIds = allNormalLevels
        row.observedLevelCount = 132
        row.observedNormalPlayableLevelIds = allNormalLevels
        row.observedNormalPlayableLevelCount = 132
        row.missingNormalPlayableLevelIds = []
        row.exercisedPlayersX = [1, 4, 8]
        row.charClassRecordingCounts = { 0: 2, 1: 3, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 }
        row.charClassesWithMin2Count = 7
        row.maxRecordingFramesScanned = 45_058
        row.longRecordingCount = 1
        row.multiClientRecordingCount = 1
      }
      return cloned as unknown as ParityMetricsReport
    }

    // 1. All floors met -> PASS (no violations, does not throw)
    const passing = makePassingReport()
    expect(evaluateDifficultyDepthGate(passing, { floors: fullFloors })).toEqual({
      applicable: true,
      violations: [],
    })
    expect(() => checkDifficultyDepthGate(passing, { floors: fullFloors })).not.toThrow()
    expect(checkDifficultyDepthGate(passing, { floors: fullFloors })).toEqual({
      applicable: true,
      violations: [],
    })
    // Also passes against committed DIFFICULTY_DEPTH_FLOORS_113C defaults
    expect(evaluateDifficultyDepthGate(passing)).toEqual({ applicable: true, violations: [] })

    // 2. Table-driven single-dimension regression checks (fail-closed)
    const singleRegressionCases: readonly {
      readonly label: string
      readonly diff: 0 | 1 | 2
      readonly mutate: (row: Record<string, unknown>) => void
      readonly pattern: RegExp
    }[] = [
      {
        label: 'normalPlayableLevels below floor',
        diff: 1,
        mutate: (row) => {
          row.observedNormalPlayableLevelIds = allNormalLevels.slice(0, 131)
          row.observedNormalPlayableLevelCount = 131
          row.missingNormalPlayableLevelIds = [132]
        },
        pattern: /Nightmare \(d=1\).*normal playable levels.*131\/132.*floor 132.*132/,
      },
      {
        label: 'requiredPlayersX missing /players 4',
        diff: 2,
        mutate: (row) => {
          row.exercisedPlayersX = [1, 8]
        },
        pattern: /Hell \(d=2\).*missing required \/players setting\(s\) \[4\]/,
      },
      {
        label: 'minRecordingsPerCharClass Druid regressed to 1',
        diff: 1,
        mutate: (row) => {
          const counts = {
            ...(row.charClassRecordingCounts as Record<PlayerCharClassId113c, number>),
          }
          counts[5] = 1
          row.charClassRecordingCounts = counts
          row.charClassesWithMin2Count = 6
        },
        pattern: /Nightmare \(d=1\).*charClass 5 \(Dru\).*regressed to 1 \(floor 2\)/,
      },
      {
        label: 'minLongRecordings regressed to 0',
        diff: 2,
        mutate: (row) => {
          row.longRecordingCount = 0
          row.maxRecordingFramesScanned = 44_999
        },
        pattern: /Hell \(d=2\).*long recordings.*45,000.*regressed to 0 \(floor 1; max observed 44,999/,
      },
      {
        label: 'minMultiClientRecordings regressed to 0',
        diff: 0,
        mutate: (row) => {
          row.multiClientRecordingCount = 0
        },
        pattern: /Normal \(d=0\).*multi-client recordings regressed to 0 \(floor 1\)/,
      },
    ]

    for (const tc of singleRegressionCases) {
      const regressed = makePassingReport()
      const row = regressed.tier2.combined.difficultyPlayers.byDifficulty[tc.diff] as unknown as Record<
        string,
        unknown
      >
      tc.mutate(row)

      const evalRes = evaluateDifficultyDepthGate(regressed, { floors: fullFloors })
      expect(evalRes.applicable, tc.label).toBe(true)
      expect(evalRes.violations, tc.label).toHaveLength(1)
      expect(evalRes.violations[0], tc.label).toMatch(tc.pattern)
      expect(() => checkDifficultyDepthGate(regressed, { floors: fullFloors }), tc.label).toThrow(
        tc.pattern,
      )
    }

    // 3. Multiple simultaneous regressions across difficulties are all accumulated and reported
    const multiRegressed = makePassingReport()
    const d0Row = multiRegressed.tier2.combined.difficultyPlayers.byDifficulty[0] as unknown as Record<
      string,
      unknown
    >
    const d2Row = multiRegressed.tier2.combined.difficultyPlayers.byDifficulty[2] as unknown as Record<
      string,
      unknown
    >
    d0Row.multiClientRecordingCount = 0
    d2Row.exercisedPlayersX = [1]
    d2Row.longRecordingCount = 0
    const multiRes = evaluateDifficultyDepthGate(multiRegressed, { floors: fullFloors })
    expect(multiRes.violations).toHaveLength(3)
    expect(() => checkDifficultyDepthGate(multiRegressed, { floors: fullFloors })).toThrow(
      /Difficulty depth gate failed \(3 violation\(s\)\)/,
    )

    // 4. `skip: true` returns `{ applicable: false, violations: [] }` without throwing even on empty report
    expect(evaluateDifficultyDepthGate(baseReport, { floors: fullFloors, skip: true })).toEqual({
      applicable: false,
      violations: [],
    })
    expect(() =>
      checkDifficultyDepthGate(baseReport, { floors: fullFloors, skip: true }),
    ).not.toThrow()
    expect(checkDifficultyDepthGate(baseReport, { floors: fullFloors, skip: true })).toEqual({
      applicable: false,
      violations: [],
    })

    // 5. CLI `--skip-k7-baseline-check` compatibility: skips difficultyDepthCheck on synthetic doc
    //    sync tests, while default `--check` enforces it and reports violations in JSON output.
    const cliDir = makeTempDir('k9-depth-cli-skip-')
    const docPath = join(cliDir, 'coverage.md')
    writeFileSync(docPath, '# Synthetic Depth CLI Doc\n', 'utf8')
    const flags = ['--manual-dir', manualDir, '--bot-dir', botDir, '--docs', docPath]

    const capturedLogs: string[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => {
      capturedLogs.push(String(msg ?? ''))
    })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(runReportParityMetricsCli(['--write-docs', '--skip-k7-baseline-check', ...flags])).toBe(
        0,
      )

      capturedLogs.length = 0
      expect(
        runReportParityMetricsCli(['--check', '--skip-k7-baseline-check', '--json', ...flags]),
      ).toBe(0)
      const skippedJson = JSON.parse(capturedLogs.join('\n')) as {
        difficultyDepthCheck: {
          applicable: boolean
          skipped: boolean
          violations: string[]
          deferredFloors: readonly DifficultyDepthDeferredFloor[]
        }
        checkPassed: boolean
      }
      expect(skippedJson.checkPassed).toBe(true)
      expect(skippedJson.difficultyDepthCheck).toEqual({
        applicable: false,
        skipped: true,
        violations: [],
        deferredFloors: DIFFICULTY_DEPTH_DEFERRED_FLOORS_113C,
      })

      capturedLogs.length = 0
      expect(runReportParityMetricsCli(['--check', '--json', ...flags])).toBe(1)
      const enforcedJson = JSON.parse(capturedLogs.join('\n')) as {
        difficultyDepthCheck: {
          applicable: boolean
          skipped: boolean
          violations: string[]
        }
        checkPassed: boolean
      }
      expect(enforcedJson.checkPassed).toBe(false)
      expect(enforcedJson.difficultyDepthCheck.applicable).toBe(true)
      expect(enforcedJson.difficultyDepthCheck.skipped).toBe(false)
      expect(enforcedJson.difficultyDepthCheck.violations.length).toBeGreaterThan(0)
      expect(
        enforcedJson.difficultyDepthCheck.violations.some((v) =>
          v.includes('normal playable levels'),
        ),
      ).toBe(true)
    } finally {
      logSpy.mockRestore()
      errSpy.mockRestore()
    }
    // Verify post-ratchet floor map and deferred blocker invariants across all 3 difficulties and 7 charClasses
    expect(DIFFICULTY_DEPTH_FLOORS_113C[0].minNormalPlayableLevels).toBe(132)
    expect(DIFFICULTY_DEPTH_FLOORS_113C[1].minNormalPlayableLevels).toBe(132)
    expect(DIFFICULTY_DEPTH_FLOORS_113C[2].minNormalPlayableLevels).toBe(132)
    for (const diff of [0, 1, 2] as const) {
      const floor = DIFFICULTY_DEPTH_FLOORS_113C[diff]
      expect(floor.requiredPlayersX).toEqual([1, 4, 8])
      expect(floor.minLongRecordings).toBeGreaterThanOrEqual(1)
      expect(floor.minMultiClientRecordings).toBeGreaterThanOrEqual(1)
      for (const cls of ALL_PLAYER_CHAR_CLASS_IDS_113C) {
        expect(floor.minRecordingsPerCharClass[cls]).toBeGreaterThanOrEqual(2)
      }
    }
    expect(REQUIRED_MULTIPLAYER_GOLDEN_RECORDING_NAMES_113C.length).toBeGreaterThanOrEqual(23)
    expect(new Set(REQUIRED_MULTIPLAYER_GOLDEN_RECORDING_NAMES_113C).size).toBe(
      REQUIRED_MULTIPLAYER_GOLDEN_RECORDING_NAMES_113C.length,
    )
    expect(DIFFICULTY_DEPTH_DEFERRED_FLOORS_113C).toEqual([])
  }, 60_000)

  it('preserves the existing 6-column difficulty table and renders the companion depth table plus optional deferredFloors note block', () => {
    const manualDir = makeTempDir('k9-depth-md-manual-')
    const botDir = makeTempDir('k9-depth-md-bot-')
    writePlayRecordingManifestAtomic(manualDir, { recordings: [] })

    writeBundleAndTrace(botDir, 'md-nm-mp', {
      difficulty: 1,
      playersX: 4,
      clientCount: 2,
      headerClients: 2,
      frames: [
        {
          frame: 3,
          playerAreaId: 1,
          playerClassIds: [0, 3],
          monsterClassIds: [19],
          s2cByClient: { '1': ['9500'], '2': ['9500'] },
        },
        {
          frame: 4,
          playerAreaId: 2,
          playerClassIds: [0, 3],
          s2cByClient: { '1': ['9500'], '2': ['9500'] },
        },
      ],
    })
    writeBundleAndTrace(botDir, 'md-nm-ama2', {
      difficulty: 1,
      playersX: 1,
      frames: [{ frame: 3, playerAreaId: 2, playerClassIds: [0] }],
    })
    writePlayRecordingManifestAtomic(botDir, {
      recordings: [
        {
          name: 'md-nm-mp',
          frames: 5,
          inputs: 1,
          dllFramesCompared: 2,
          dllMatchingFrames: 2,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'MP-WORLD',
        },
        {
          name: 'md-nm-ama2',
          frames: 4,
          inputs: 1,
          dllFramesCompared: 1,
          dllMatchingFrames: 1,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          group: 'K9-DIFF',
        },
      ],
    })

    const report = computeParityMetrics({
      manualDir,
      botDir,
      extractedData: extracted,
      catalog,
      dllCoverageOverride: makePassingDllCoverage(),
    })

    // 1. Default / empty deferredFloors: existing 6-column table preserved + companion depth table rendered, NO deferred block.
    const mdNoDeferred = renderCoverageMarkdownSection(report, { deferredFloors: [] })
    const legacyHeadingIdx = mdNoDeferred.indexOf(
      '#### 难度与 `/players` 覆盖矩阵（Manual ∪ Bot，零分歧 F3+）',
    )
    const depthHeadingIdx = mdNoDeferred.indexOf(
      '#### 按难度深度覆盖审计（关卡 / 职业 / 多人 / 长局，Manual ∪ Bot，零分歧 F3+）',
    )
    expect(legacyHeadingIdx).toBeGreaterThanOrEqual(0)
    expect(depthHeadingIdx).toBeGreaterThan(legacyHeadingIdx)

    // Existing 6-column table header and row format strictly preserved
    expect(mdNoDeferred).toContain(
      '| 难度 | 零分歧录制数 | F3+ 帧数 | 观测关卡数 | 观测非 NPC 怪物类 | 已覆盖 `playersX` |',
    )
    expect(mdNoDeferred).toContain('| Nightmare (d=1) | 2 | 3 | 2 | 1 | `1`, `4` |')

    // Companion depth table header and formatted rows
    expect(mdNoDeferred).toContain(
      '| 难度 | 普通可玩关卡（`L1..L132`） | 职业录制数（`Ama/Sor/Nec/Pal/Bar/Dru/Ass`，F3+ `t0[1]`） | `>= 2` 职业数 | 多人录制数（权威 Trace） | 单局最大 F3+ 帧数 | 长局录制数（`>= 45,000f`） |',
    )
    expect(mdNoDeferred).toContain(
      '| Normal (d=0) | 0 / 132 (0.00%) | `0 / 0 / 0 / 0 / 0 / 0 / 0` | 0 / 7 | 0 | 0 | 0 |',
    )
    expect(mdNoDeferred).toContain(
      '| Nightmare (d=1) | 2 / 132 (1.52%) | `2 / 0 / 0 / 1 / 0 / 0 / 0` | 1 / 7 | 1 | 2 | 0 |',
    )
    expect(mdNoDeferred).toContain(
      '| Hell (d=2) | 0 / 132 (0.00%) | `0 / 0 / 0 / 0 / 0 / 0 / 0` | 0 / 7 | 0 | 0 | 0 |',
    )
    expect(mdNoDeferred).toContain(
      '- **主客户端职业录制数（`Ama/Sor/Nec/Pal/Bar/Dru/Ass`，F3+ `t0[uid=1]`）**：Normal (d=0) `0 / 0 / 0 / 0 / 0 / 0 / 0` (0/7)、Nightmare (d=1) `2 / 0 / 0 / 0 / 0 / 0 / 0` (1/7)、Hell (d=2) `0 / 0 / 0 / 0 / 0 / 0 / 0` (0/7)。',
    )
    expect(report.tier2.combined.difficultyPlayers.byDifficulty[1].primaryCharClassRecordingCounts).toEqual({
      0: 2,
      1: 0,
      2: 0,
      3: 0,
      4: 0,
      5: 0,
      6: 0,
    })
    expect(report.tier2.combined.difficultyPlayers.byDifficulty[1].primaryCharClassesWithMin2Count).toBe(1)
    expect(mdNoDeferred).not.toContain('按难度门禁延后项')

    // 2. Non-empty deferredFloors renders the explicit blockquote note with every field
    const sampleDeferred: readonly DifficultyDepthDeferredFloor[] = [
      {
        difficulty: 1,
        dimension: 'normalPlayableLevels',
        target: '132 / 132',
        achievedBaseline: '130 / 132',
        issue: 2299,
        reason: 'Synthetic NM Baal wave divergence',
      },
      {
        difficulty: 2,
        dimension: 'multiClientRecordings',
        target: '>= 1',
        achievedBaseline: '0',
        issue: 2300,
        reason: 'Synthetic Hell 8P sync divergence',
      },
    ]
    const mdWithDeferred = renderCoverageMarkdownSection(report, {
      deferredFloors: sampleDeferred,
    })
    expect(mdWithDeferred).toContain(
      '> **按难度门禁延后项（受未修复 `src/server/` 分歧阻塞，共 2 项）**：',
    )
    expect(mdWithDeferred).toContain(
      '> - **Nightmare (d=1) / `normalPlayableLevels`**：目标 132 / 132，当前零分歧基线 130 / 132（阻塞追踪 #2299 — Synthetic NM Baal wave divergence）',
    )
    expect(mdWithDeferred).toContain(
      '> - **Hell (d=2) / `multiClientRecordings`**：目标 >= 1，当前零分歧基线 0（阻塞追踪 #2300 — Synthetic Hell 8P sync divergence）',
    )
  })
})
