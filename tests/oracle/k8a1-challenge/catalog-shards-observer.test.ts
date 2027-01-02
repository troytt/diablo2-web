/**
 * `#2067` (`[K8a-1]`) Gate 2b empirical-challenge regression tests for the multi-Act catalog
 * schema / extractor, multi-catalog progress accounting, per-Act Vitest shard partitioning and
 * the read-only kernel observer.
 *
 * All injections happen on in-memory documents or on copies under the OS temp dir.
 */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import type { LocalAreaBootstrapResolver } from '../../../src/netproto/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  DEFAULT_ACT1_CATALOG_PATH,
  loadAndValidateAct1Catalog,
} from '../../../tools/oracle/act1-catalog-schema.ts'
import {
  ACT_GROUP_IDS_BY_SCOPE,
  ALL_BOT_RECORDING_GROUP_IDS,
  ALL_CATALOG_GROUP_IDS,
  groupToActShard,
  loadAndValidateActCatalog,
  validateActCatalog,
  type ActCatalogCell,
  type ActCatalogDocument,
} from '../../../tools/oracle/act-catalog-schema.ts'
import {
  BotDriver,
  extractReadOnlyKernelView,
  observeTrueTalRashaTombLevelId,
  readActLevels,
  readActiveRooms,
  readActiveUnits,
  readGameRngSeeds,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerState,
} from '../../../tools/oracle/bot/index.ts'
import {
  extractActCatalogData,
  extractAllNormalCatalogData,
  type NormalWorldCatalogData,
} from '../../../tools/oracle/extract-act-catalog-data.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  readPlayRecordingManifest,
  type PlayRecordingManifest,
  type PlayRecordingManifestEntry,
} from '../../../tools/oracle/play-recording-manifest.ts'
import { computeBotCatalogProgress } from '../../../tools/oracle/report-parity-metrics.ts'
import {
  BOT_SHARD_GROUPS,
  assertBotShardExhaustivenessAndDisjointness,
  assertPlayRecordingEntry,
} from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const SORC_SAVE_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s')
const ACT2_SAVE_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k4-act2-quest.d2s')

function makeA2Cell(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cellId: 'a2g1-a2q1-radament',
    group: 'A2G1',
    title: 'Act 2 Sewers L1-3 + Radament',
    prereqSave: 'tests/fixtures/oracle/saves/k8/k8a-a2-fresh.d2s',
    seed: 12345,
    difficulty: 0,
    maxFrames: 4500,
    goal: 'quest-a2q1-radaments-lair',
    targetLevels: [40, 47, 48, 49],
    expectedMonsters: [3, 29, 96, 173, 229],
    expectedSkills: [47, 54],
    expectedQuestMilestones: [
      {
        questWordIndex: 9,
        requiredBitsMask: 0x2002,
        milestoneId: 'a2q1-kill-radament',
        description: 'Kill Radament in Sewers L3',
      },
    ],
    params: { primarySkillId: 47, claimReward: true },
    ...overrides,
  }
}

function makeA2Doc(
  cells: readonly unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    act: 2,
    difficulty: 0,
    excludedLevels: [133, 134, 135, 136],
    cells,
    ...overrides,
  }
}

describe('[#2067] challenge: multi-Act catalog schema & extractor', () => {
  let world: NormalWorldCatalogData

  beforeAll(() => {
    world = extractAllNormalCatalogData()
  }, 300_000)

  it('extracts byte-identical data on repeated runs', () => {
    const replacer = (_k: string, v: unknown): unknown =>
      v instanceof Map ? [...v.entries()] : v instanceof Set ? [...v.values()] : v
    for (const scope of [1, 2, 3, 4, 5, 'cow'] as const) {
      const a = JSON.stringify(extractActCatalogData(scope), replacer)
      const b = JSON.stringify(extractActCatalogData(scope), replacer)
      expect(a.length).toBeGreaterThan(1000)
      expect(b).toBe(a)
    }
    expect(JSON.stringify(extractAllNormalCatalogData(), replacer)).toBe(
      JSON.stringify(world, replacer),
    )
  }, 300_000)

  it('loads the committed K7 Act 1 catalog identically through the K7 and the multi-Act loaders', () => {
    const k7 = loadAndValidateAct1Catalog(DEFAULT_ACT1_CATALOG_PATH)
    const multi = loadAndValidateActCatalog(DEFAULT_ACT1_CATALOG_PATH, 1, world.byScope[1], {
      requireComplete: true,
    })
    expect(multi.cells).toHaveLength(28)
    expect(JSON.parse(JSON.stringify(multi))).toEqual(JSON.parse(JSON.stringify(k7)))
    // The on-disk JSON round-trips unchanged (no silent key dropping / defaulting).
    expect(JSON.parse(JSON.stringify(multi))).toEqual(
      JSON.parse(readFileSync(DEFAULT_ACT1_CATALOG_PATH, 'utf8')),
    )
  })

  it('accepts the reference Act 2 cell and rejects malformed, duplicate, out-of-range and cross-Act variants', () => {
    const data = world.byScope[2]
    expect(validateActCatalog(makeA2Doc([makeA2Cell()]), 2, data).cells).toHaveLength(1)

    const rejectDoc = (doc: unknown, label: string): void => {
      expect(() => validateActCatalog(doc, 2, data), label).toThrow()
    }
    const rejectCell = (overrides: Record<string, unknown>, label: string): void => {
      rejectDoc(makeA2Doc([makeA2Cell(overrides)]), label)
    }

    // Malformed roots.
    for (const bad of [null, undefined, 42, 'catalog', [], [makeA2Cell()]]) {
      rejectDoc(bad, `root=${JSON.stringify(bad)}`)
    }
    rejectDoc(makeA2Doc([]), 'empty cells')
    rejectDoc(makeA2Doc([makeA2Cell()], { schemaVersion: 2 }), 'schemaVersion 2')
    rejectDoc(makeA2Doc([makeA2Cell()], { difficulty: 1 }), 'difficulty 1')
    rejectDoc(makeA2Doc([makeA2Cell()], { bogus: true }), 'unknown root key')
    rejectDoc(makeA2Doc([makeA2Cell()], { excludedLevels: [41] }), 'excluding in-scope level')
    rejectDoc(makeA2Doc([makeA2Cell()], { excludedLevels: [133, 133] }), 'duplicate excluded level')
    rejectDoc(makeA2Doc([null]), 'null cell')
    rejectDoc(makeA2Doc(['cell']), 'string cell')

    // Cross-Act: document scope, group, level, quest word, monster.
    rejectDoc(makeA2Doc([makeA2Cell()], { act: 3 }), 'act 3 doc validated as Act 2')
    rejectDoc(makeA2Doc([makeA2Cell()], { act: 'cow' }), 'cow doc validated as Act 2')
    rejectCell({ group: 'G1' }, 'Act 1 group')
    rejectCell({ group: 'A3G1' }, 'Act 3 group')
    rejectCell({ group: 'COW' }, 'cow group')
    rejectCell({ group: 'A2G9' }, 'unknown group')
    rejectCell({ targetLevels: [39] }, 'cow level')
    rejectCell({ targetLevels: [38] }, 'Act 1 level')
    rejectCell({ targetLevels: [75] }, 'Act 3 level')
    rejectCell({ targetLevels: [133] }, 'Hell-only level')
    rejectCell({ targetLevels: [41] }, 'level of another Act 2 group')
    rejectCell({ expectedMonsters: [242] }, 'Act 3 boss')
    rejectCell({ expectedMonsters: [156] }, 'Act 1 boss')
    rejectCell(
      {
        expectedQuestMilestones: [
          { questWordIndex: 22, requiredBitsMask: 1, milestoneId: 'x-y', description: 'd' },
        ],
      },
      'Act 3 quest word',
    )

    // Duplicates.
    rejectDoc(makeA2Doc([makeA2Cell(), makeA2Cell()]), 'duplicate cellId')
    rejectDoc(
      makeA2Doc([
        makeA2Cell(),
        makeA2Cell({ cellId: 'a2g1-second' }),
      ]),
      'duplicate milestoneId across cells',
    )
    rejectCell({ targetLevels: [40, 47, 47] }, 'duplicate level')
    rejectCell({ expectedMonsters: [3, 3] }, 'duplicate monster')
    rejectCell({ expectedSkills: [47, 47] }, 'duplicate skill')

    // Out-of-range / wrong type scalars.
    rejectCell({ seed: 0 }, 'seed 0')
    rejectCell({ seed: 0x100000000 }, 'seed > u32')
    rejectCell({ seed: 1.5 }, 'fractional seed')
    rejectCell({ seed: '12345' }, 'string seed')
    rejectCell({ maxFrames: 0 }, 'maxFrames 0')
    rejectCell({ maxFrames: 100001 }, 'maxFrames > 100000')
    rejectCell({ difficulty: 1 }, 'cell difficulty 1')
    rejectCell({ targetLevels: [] }, 'empty targetLevels')
    rejectCell({ targetLevels: [40.5] }, 'fractional level')
    rejectCell({ targetLevels: ['40'] }, 'string level')
    rejectCell({ expectedMonsters: [-1] }, 'negative monster')
    rejectCell({ expectedMonsters: [1024] }, 'monster > 1023')
    rejectCell({ expectedSkills: [] }, 'empty skills')
    rejectCell({ expectedSkills: [357] }, 'skill > 356')
    rejectCell({ goal: 'quest-a9q9-nope' }, 'unknown goal')
    rejectCell({ cellId: 'A2G1_Upper' }, 'non-kebab cellId')
    rejectCell({ cellId: '' }, 'empty cellId')
    rejectCell({ title: '' }, 'empty title')
    rejectCell({ bogus: 1 }, 'unknown cell key')
    rejectCell({ params: { primarySkillId: 47, bogus: 1 } }, 'unknown params key')
    rejectCell({ params: { primarySkillId: 55 } }, 'primarySkillId not in expectedSkills')
    for (const [idx, mask, label] of [
      [48, 1, 'quest word 48'],
      [-1, 1, 'quest word -1'],
      [9, 0, 'zero mask'],
      [9, 0x10000, 'mask > u16'],
      [9, 1.5, 'fractional mask'],
    ] as const) {
      rejectCell(
        {
          expectedQuestMilestones: [
            { questWordIndex: idx, requiredBitsMask: mask, milestoneId: 'm-1', description: 'd' },
          ],
        },
        label,
      )
    }
    rejectCell(
      {
        expectedQuestMilestones: [
          { questWordIndex: 9, requiredBitsMask: 1, milestoneId: 'm-1', description: 'd', extra: 1 },
        ],
      },
      'unknown milestone key',
    )

    // prereqSave must stay a repo-relative fixture path (no traversal / absolute paths).
    for (const badPath of [
      '/abs/tests/fixtures/oracle/saves/k8/x.d2s',
      '../tests/fixtures/oracle/saves/k8/x.d2s',
      'tests/fixtures/oracle/saves/k8/../../../../x.d2s',
      'tests/fixtures/oracle/saves/k8/x.d2s.bak',
      'tests/fixtures/oracle/saves/k8/X.d2s',
      '',
    ]) {
      rejectCell({ prereqSave: badPath }, `prereqSave=${badPath}`)
    }
  })

  it('does not let a cell of one catalog be satisfied by a same-named recording of another catalog', () => {
    // An Act 2 cell that (illegally) reuses an Act 1 cellId must not be reported as a
    // zero-divergence Act 2 cell on the strength of the Act 1 recording.
    const act1 = loadAndValidateAct1Catalog(DEFAULT_ACT1_CATALOG_PATH)
    const act2 = validateActCatalog(
      makeA2Doc([makeA2Cell({ cellId: 'g1-blood-moor-paladin' })]),
      2,
      world.byScope[2],
    ) as ActCatalogDocument
    const manifest: PlayRecordingManifest = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)

    let progress: ReturnType<typeof computeBotCatalogProgress> | null = null
    let threw = false
    try {
      progress = computeBotCatalogProgress(manifest, [act1, act2])
    } catch {
      threw = true
    }
    if (!threw) {
      const a2g1 = progress!.byGroup.find((g) => g.group === 'A2G1')
      expect(a2g1?.zeroDivergenceCells ?? 0).toBe(0)
      expect(progress!.zeroDivergenceCells).toBe(28)
    }
  })

  it('reports a catalog cell without any recording as unrun, never as covered', () => {
    const act1 = loadAndValidateAct1Catalog(DEFAULT_ACT1_CATALOG_PATH)
    const act2 = validateActCatalog(
      makeA2Doc([makeA2Cell({ cellId: 'a2g1-synthetic-unrun-cell' })]),
      2,
      world.byScope[2],
    ) as ActCatalogDocument
    const manifest = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)
    const progress = computeBotCatalogProgress(manifest, [act1, act2])
    expect(progress.totalCells).toBe(29)
    expect(progress.zeroDivergenceCells).toBe(28)
    expect(progress.unrunCells).toBe(1)
    expect(progress.byGroup.find((g) => g.group === 'A2G1')).toMatchObject({
      totalCells: 1,
      zeroDivergenceCells: 0,
      unrunCells: 1,
    })
  })
})

describe('[#2067] challenge: per-Act Vitest shard partition', () => {
  const manifest = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)

  it('assigns every committed bot recording to exactly one shard and the shard sizes add up', () => {
    assertBotShardExhaustivenessAndDisjointness(manifest.recordings)
    const shardNames = Object.keys(BOT_SHARD_GROUPS).sort()
    expect(shardNames).toEqual([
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
    const perShard = Object.entries(BOT_SHARD_GROUPS).map(([shard, groups]) => {
      const set = new Set<string>(groups)
      return [shard, manifest.recordings.filter((r) => r.group !== undefined && set.has(r.group)).length] as const
    })
    const counts = Object.fromEntries(perShard) as Record<string, number>
    expect(counts.act1).toBe(28)
    expect(counts.act2).toBeGreaterThanOrEqual(5)
    for (const r of manifest.recordings) {
      expect(r.group).toBeDefined()
      const matchingShards = Object.entries(BOT_SHARD_GROUPS)
        .filter(([, groups]) => (groups as readonly string[]).includes(r.group!))
        .map(([shard]) => shard)
      expect(matchingShards).toEqual([groupToActShard(r.group!)])
    }
    expect(perShard.reduce((n, [, c]) => n + c, 0)).toBe(manifest.recordings.length)
  })

  it('routes a new recording of any catalog group to exactly its Act shard and refuses unroutable ones', () => {
    const base: PlayRecordingManifestEntry = {
      name: 'synthetic',
      frames: 10,
      inputs: 0,
      dllFramesCompared: 8,
      dllMatchingFrames: 8,
      dllFirstDivergence: null,
      dllFirstStateDivergence: null,
      outcome: 'zero-divergence',
      cellId: 'synthetic',
    }
    for (const group of ALL_BOT_RECORDING_GROUP_IDS) {
      const owners = Object.entries(BOT_SHARD_GROUPS)
        .filter(([, groups]) => (groups as readonly string[]).includes(group))
        .map(([shard]) => shard)
      expect(owners, group).toEqual([groupToActShard(group)])
      expect(() =>
        assertBotShardExhaustivenessAndDisjointness([...manifest.recordings, { ...base, group }]),
      ).not.toThrow()
    }
    expect(ALL_CATALOG_GROUP_IDS).toHaveLength(23)
    expect(ACT_GROUP_IDS_BY_SCOPE[2]).toContain('A2G3')
    for (const group of [undefined, '', 'G7', 'A2G6', 'a2g1', 'A2G1 ', 'COW2']) {
      const entry = group === undefined ? base : { ...base, group }
      expect(
        () => assertBotShardExhaustivenessAndDisjointness([...manifest.recordings, entry]),
        `group=${String(group)}`,
      ).toThrow()
    }
  })
})

describe('[#2067] challenge: shard replay detects an injected real-DLL trace divergence', () => {
  let scratch: string

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'k8a1-shard-inject-'))
  })

  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true })
  })

  it('accepts the pristine copy and rejects a copy whose DLL trace has one flipped S2C byte', async () => {
    const name = 'g2-cold-plains'
    const entry = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR).recordings.find(
      (r) => r.name === name,
    )
    expect(entry).toBeDefined()
    for (const suffix of ['.d2play.json', '.dll-trace.ndjson.gz']) {
      cpSync(join(BOT_PLAY_RECORDINGS_DIR, `${name}${suffix}`), join(scratch, `${name}${suffix}`))
    }
    const pristine = await assertPlayRecordingEntry(scratch, 'bot', entry!)
    expect(pristine).toMatchObject({ actualPktDiv: null, actualStateDiv: null })

    const tracePath = join(scratch, `${name}.dll-trace.ndjson.gz`)
    const lines = gunzipSync(readFileSync(tracePath)).toString('utf8').split('\n')
    let injectedFrame = -1
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]!.startsWith('{"frame"')) continue
      const row = JSON.parse(lines[i]!) as { frame: number; s2c?: string[] }
      if (row.frame < 100 || !Array.isArray(row.s2c) || row.s2c.length === 0) continue
      const pkt = row.s2c[0]!
      row.s2c[0] = `${pkt.slice(0, -2)}${pkt.endsWith('00') ? '01' : '00'}`
      lines[i] = JSON.stringify(row)
      injectedFrame = row.frame
      break
    }
    expect(injectedFrame).toBeGreaterThanOrEqual(100)
    writeFileSync(tracePath, gzipSync(Buffer.from(lines.join('\n'), 'utf8')))

    await expect(assertPlayRecordingEntry(scratch, 'bot', entry!)).rejects.toThrow()
  }, 180_000)
})

describe('[#2067] challenge: kernel observer is side-effect free', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }, 120_000)

  function runScripted(d2sPath: string, observeEveryFrame: boolean) {
    const driver = BotDriver.create({
      d2s: new Uint8Array(readFileSync(d2sPath)),
      mapSeed: 0x13572468,
      difficulty: 0,
      resolveAreaBootstrap,
      maxFrames: 400,
    })
    const tombIds: Array<number | null> = []
    for (let f = 0; f < 60; f++) {
      driver.stepFrames(1)
      if (f === 5) driver.checkpointQuestLog()
      if (!observeEveryFrame) continue
      const view = extractReadOnlyKernelView(driver.adapter)
      readPlayerState(view)
      const items = readPlayerInventoryItems(view)
      for (const it of items) {
        expect(Number.isInteger(it.gridX)).toBe(true)
        expect(Number.isInteger(it.gridY)).toBe(true)
      }
      readActiveRooms(view)
      readLoadedCollisionGrid(view)
      readActiveUnits(view)
      readActLevels(view)
      for (const levelId of [1, 2, 3, 8, 40, 41, 47, 66, 73, 74]) {
        readGeneratedLevelRooms(view, levelId)
      }
      tombIds.push(observeTrueTalRashaTombLevelId(view))
      tombIds.push(observeTrueTalRashaTombLevelId(driver.adapter))
    }
    const seeds = readGameRngSeeds(extractReadOnlyKernelView(driver.adapter))
    const exported = driver.finishAndExport('challenge-observer')
    return { seeds, d2cap: exported.bundle.d2cap, frames: driver.frame, tombIds }
  }

  it('leaves RNG seeds and the full S2C stream byte-identical whether or not every observer runs each frame (Act 1)', () => {
    const quiet = runScripted(SORC_SAVE_PATH, false)
    const observed = runScripted(SORC_SAVE_PATH, true)
    expect(observed.frames).toBe(quiet.frames)
    expect(observed.seeds).toEqual(quiet.seeds)
    expect(observed.d2cap).toBe(quiet.d2cap)
    // Act 2 is not loaded on an Act 1 save: the tomb observer must report null, not a guess.
    expect(new Set(observed.tombIds)).toEqual(new Set([null]))
  }, 180_000)

  it('leaves RNG seeds and the full S2C stream byte-identical on an Act 2 save and reports a stable true-tomb level', () => {
    const quiet = runScripted(ACT2_SAVE_PATH, false)
    const observed = runScripted(ACT2_SAVE_PATH, true)
    expect(observed.frames).toBe(quiet.frames)
    expect(observed.seeds).toEqual(quiet.seeds)
    expect(observed.d2cap).toBe(quiet.d2cap)
    const distinct = [...new Set(observed.tombIds)]
    expect(distinct).toHaveLength(1)
    expect(distinct[0]).not.toBeNull()
    expect(distinct[0]!).toBeGreaterThanOrEqual(66)
    expect(distinct[0]!).toBeLessThanOrEqual(72)
  }, 180_000)
})
