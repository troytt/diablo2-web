import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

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
  DEFAULT_COVERAGE_DOC_PATH,
  DLL_COVERAGE_FLOOR_EXECUTED,
  DLL_COVERAGE_FLOOR_PCT,
  K7_METRICS_END_MARKER,
  K7_METRICS_START_MARKER,
  QUEST_CHAIN_DEFINITIONS,
  REACHABLE_EXPANSION_MONAI_IDS,
  REACHABLE_EXPANSION_SUMMON_CLASS_IDS,
  applyK7MetricsSectionToMarkdown,
  assertDllCoverageFloor,
  checkCoverageDocSync,
  computeBotCatalogProgress,
  computeParityMetrics,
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
  renderCoverageMarkdownSection,
  runReportParityMetricsCli,
  type DllFunctionCoverageTier,
  type ParityMetricsReport,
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
  readonly monsterClassIds?: readonly number[]
  readonly inputs?: readonly (readonly [number, string])[]
  readonly s2c?: readonly string[]
}

function buildTraceNdjson(frames: readonly SyntheticFrame[]): string {
  const lines: string[] = [
    JSON.stringify({
      schema: 'd2oracle/1',
      source: 'oracle',
      initSeed: 12345,
      s2c: true,
    }),
  ]
  for (const fr of frames) {
    const t0 =
      fr.playerAreaId !== undefined ? [[1, 1, 5, 5000, 4500, 111, 222, fr.playerAreaId]] : []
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
      s2c: fr.s2c ?? [],
    }
    if (fr.inputs !== undefined && fr.inputs.length > 0) {
      row.in = fr.inputs
    }
    lines.push(JSON.stringify(row))
  }
  return `${lines.join('\n')}\n`
}

function writeGzippedTrace(dir: string, name: string, frames: readonly SyntheticFrame[]): void {
  const ndjson = buildTraceNdjson(frames)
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
  it('passes Tier 3 floor at 3,516 / 4,810 (73.10%) and fails loudly at 3,515 / 4,810 (73.08%)', () => {
    const atFloor = makePassingDllCoverage(3516)
    expect(atFloor.combinedPct).toBe(73.1)
    expect(atFloor.floorPassed).toBe(true)
    expect(() => assertDllCoverageFloor(atFloor)).not.toThrow()

    const belowFloor = makePassingDllCoverage(3515)
    expect(belowFloor.combinedPct).toBe(73.08)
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

describe('Live Repository Parity Metrics Reproducibility (13 Manual Recordings + coverage.md)', () => {
  let liveReport: ParityMetricsReport

  beforeAll(() => {
    liveReport = computeParityMetrics({ extractedData: extracted })
  }, 30_000)

  it('reproduces exact Tier 1, Tier 2, and Tier 3 baseline numbers on the 13 manual recordings', () => {
    // Tier 1: Manual 13/13 zero-divergence, 20,596/20,596 compared frames
    expect(liveReport.tier1.manual).toEqual({
      totalRecordings: 13,
      zeroDivergenceCount: 13,
      divergedCount: 0,
      blockedCount: 0,
      recordingZeroDivergencePct: 100,
      framesCompared: 20596,
      matchingFrames: 20596,
      frameMatchPct: 100,
    })
    expect(liveReport.tier1.botCatalog.totalCells).toBeGreaterThanOrEqual(catalog.cells.length)
    expect(liveReport.tier1.botCatalog.totalCells).toBeGreaterThanOrEqual(28)

    // Tier 2 — Manual Pre-Pilot Baseline (DLL-trace F3+ ONLY)
    const manual = liveReport.tier2.manual
    expect(manual.levels.act1NormalCoveredIds).toEqual([1, 2, 8])
    expect(manual.levels.act1NormalCoveredCount).toBe(3)
    expect(manual.levels.act1NormalDenominator).toBe(38)
    expect(manual.levels.globalCoveredCount).toBe(3)
    expect(manual.levels.globalDenominator).toBe(136)

    expect(manual.monsters.act1LevelsTxtCoveredIds).toEqual([5, 19, 63])
    expect(manual.monsters.act1LevelsTxtDenominator).toBe(56)
    expect(manual.monsters.act1PresetBossCoveredIds).toEqual([])
    expect(manual.monsters.act1PresetBossDenominator).toBe(5)
    expect(manual.monsters.act1CombinedHostileCoveredCount).toBe(3)
    expect(manual.monsters.act1CombinedHostileDenominator).toBe(61)
    expect(manual.monsters.excludedNpcIdsObserved).toEqual([147, 148, 150, 152, 154, 155])
    expect(manual.monsters.globalEnabledNonNpcCoveredCount).toBe(16)
    expect(manual.monsters.globalEnabledNonNpcDenominator).toBe(644)

    expect(manual.skills.selectedClassicCount).toBe(106)
    expect(manual.skills.classicDenominator).toBe(150)
    expect(manual.skills.selectedLodCount).toBe(106)
    expect(manual.skills.lodDenominator).toBe(210)
    expect(manual.skills.selectedAllCount).toBe(107)
    expect(manual.skills.castClassicCount).toBe(86)
    expect(manual.skills.castLodCount).toBe(86)
    expect(manual.skills.castAllCount).toBe(88)
    expect(manual.skills.unattributedCastPackets).toBe(0)

    expect(manual.quests.verifiedFullQuestsCount).toBe(0)
    expect(manual.quests.act1QuestDenominator).toBe(6)
    expect(manual.quests.verifiedMilestonesCount).toBe(0)
    expect(manual.quests.act1MilestoneDenominator).toBe(19)
    expect(manual.quests.s2cPacketCounts.pkt28QuestInfo).toBe(2)
    expect(manual.quests.s2cPacketCounts.pkt29GameQuestLog).toBe(2)
    expect(manual.quests.s2cPacketCounts.pkt5DQuestStatus).toBe(1)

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
})
