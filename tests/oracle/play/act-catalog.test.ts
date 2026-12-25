/**
 * `#2067` (`[K8a-1]`) unit tests for the generalized Multi-Act MPQ extractor
 * (`tools/oracle/extract-act-catalog-data.ts`) and Multi-Act catalog schema
 * (`tools/oracle/act-catalog-schema.ts`).
 */

import { describe, expect, it } from 'vitest'

import { getSharedMountedArchives } from '../../../src/baker/mpq-archive-source.ts'
import { numberCell, parseTable, textCell } from '../../../src/common/items/tables.ts'
import { DEFAULT_ACT1_CATALOG_PATH } from '../../../tools/oracle/act1-catalog-schema.ts'
import {
  ACT_GROUP_IDS_BY_SCOPE,
  ALL_CATALOG_GROUP_IDS,
  CATALOG_FILENAMES_BY_SCOPE,
  GROUP_LEVEL_PARTITION,
  NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE,
  ActCatalogValidationError,
  discoverExistingActCatalogPaths,
  groupToActShard,
  isValidCatalogGroupId,
  loadAndValidateActCatalog,
  validateActCatalog,
  type ActCatalogCell,
  type ActCatalogDocument,
} from '../../../tools/oracle/act-catalog-schema.ts'
import {
  ACT5_GUEST_GROUP_ID,
  Act5GuestCatalogValidationError,
  DEFAULT_ACT5_GUEST_CATALOG_PATH,
  loadAndValidateAct5GuestCatalog,
  validateAct5GuestCatalog,
  type Act5GuestCatalogDocument,
} from '../../../tools/oracle/act5-guest-catalog-schema.ts'
import {
  ACT5_GUEST_MINION_IDS,
  ACT5_NON_SPAWNABLE_NMON_IDS,
  ACT5_NORMAL_UNSPAWNABLE_UNLOCKED_IDS,
  ACT_NORMAL_LEVEL_RANGES,
  ALL_ACT_SCOPES,
  EXCLUDED_HELL_ONLY_LEVEL_IDS,
  PRESET_SCRIPTED_BOSS_CLASSES_BY_ACT,
  extractAct5GuestMonsterPool,
  extractActCatalogData,
  extractAllNormalCatalogData,
  formatNormalWorldCatalogSummary,
  getMonsterPoolForLevel,
} from '../../../tools/oracle/extract-act-catalog-data.ts'

describe('[#2067] Multi-Act MPQ Extractor (extract-act-catalog-data.ts)', () => {
  const world = extractAllNormalCatalogData()

  it('extracts exact Normal playable levels (132 across Acts 1..5 + Cow) and excludes Hell-only L133..L136', () => {
    expect(ALL_ACT_SCOPES).toEqual([1, 2, 3, 4, 5, 'cow'])
    expect(ACT_NORMAL_LEVEL_RANGES).toEqual({
      1: [1, 38],
      2: [40, 74],
      3: [75, 102],
      4: [103, 108],
      5: [109, 132],
      cow: [39, 39],
    })
    expect(EXCLUDED_HELL_ONLY_LEVEL_IDS).toEqual([133, 134, 135, 136])

    expect(world.byScope[1].levelIds).toHaveLength(38)
    expect(world.byScope[2].levelIds).toHaveLength(35)
    expect(world.byScope[3].levelIds).toHaveLength(28)
    expect(world.byScope[4].levelIds).toHaveLength(6)
    expect(world.byScope[5].levelIds).toHaveLength(24)
    expect(world.byScope.cow.levelIds).toEqual([39])

    expect(world.allNormalLevelIds).toHaveLength(132)
    expect(world.allNormalLevelIds[0]).toBe(1)
    expect(world.allNormalLevelIds[world.allNormalLevelIds.length - 1]).toBe(132)
    for (const hellLvl of EXCLUDED_HELL_ONLY_LEVEL_IDS) {
      expect(world.allNormalLevelIds).not.toContain(hellLvl)
    }

    // Parameterized single-scope extraction matches extractAllNormalCatalogData exactly.
    for (const scope of ALL_ACT_SCOPES) {
      const single = extractActCatalogData(scope, 0)
      expect(single.levelIds).toEqual(world.byScope[scope].levelIds)
      expect(single.levelsTxtMonsterIds).toEqual(world.byScope[scope].levelsTxtMonsterIds)
      expect(single.presetBossIds).toEqual(world.byScope[scope].presetBossIds)
    }
  })

  it('matches exact verified Normal Levels.txt non-NPC counts (244 union) and 23 preset/scripted boss slots', () => {
    expect(world.byScope[1].levelsTxtMonsterIds).toHaveLength(56)
    expect(world.byScope[2].levelsTxtMonsterIds).toHaveLength(58)
    expect(world.byScope[3].levelsTxtMonsterIds).toHaveLength(57)
    expect(world.byScope[4].levelsTxtMonsterIds).toHaveLength(21)
    expect(world.byScope[5].levelsTxtMonsterIds).toHaveLength(52)
    expect(world.byScope.cow.levelsTxtMonsterIds).toEqual([391])

    // Act 2 and Act 3 share exactly one Normal Levels.txt monster class (`99:mummy4`),
    // so 56 + 58 + 57 + 21 + 52 + 1 = 245 per-Act slots -> 244 distinct union.
    const act2Set = new Set(world.byScope[2].levelsTxtMonsterIds)
    const act2And3Overlap = world.byScope[3].levelsTxtMonsterIds.filter((id) => act2Set.has(id))
    expect(act2And3Overlap).toEqual([99])
    expect(world.globalNormalLevelsTxtMonsterIds).toHaveLength(244)

    // Exact per-Act preset/scripted boss classes (5 + 4 + 4 + 3 + 7 + 0 = 23).
    expect(world.byScope[1].presetBossIds).toEqual([156, 267, 276, 365, 402])
    expect(world.byScope[2].presetBossIds).toEqual([211, 229, 250, 284])
    expect(world.byScope[3].presetBossIds).toEqual([242, 345, 346, 347])
    expect(world.byScope[4].presetBossIds).toEqual([243, 256, 409])
    expect(world.byScope[5].presetBossIds).toEqual([443, 494, 526, 543, 544, 562, 571])
    expect(world.byScope.cow.presetBossIds).toEqual([])
    expect(PRESET_SCRIPTED_BOSS_CLASSES_BY_ACT[1]).toEqual([156, 267, 276, 365, 402])

    expect(world.globalPresetBossSlotsCount).toBe(23)
    expect(world.globalPresetBossUniqueIds).toHaveLength(23)
    // `276:skmage_pois3` is Bone Ash in Act 1 L35 AND a regular monster in Act 2 L55/L59,
    // leaving 22 boss classes outside the global Normal Levels.txt union.
    expect(world.globalPresetBossOutsideLevelsTxtIds).toHaveLength(22)
    expect(world.globalPresetBossOutsideLevelsTxtIds).not.toContain(276)
    expect(world.globalAllNormalHostileMonsterIds).toHaveLength(266)

    // Strict NPC exclusion across all scopes.
    const npcSet = new Set(world.townNpcClassIds)
    expect(world.townNpcClassIds).toHaveLength(59)
    expect(world.globalMonStatsSummary.enabledNonNpcRows).toBe(644)
    for (const id of world.globalAllNormalHostileMonsterIds) {
      expect(npcSet.has(id)).toBe(false)
    }
  })

  it('captures verified MPQ edge cases (umon-only classes, L110 numMon=2, 545:baaltaunt killable=false, 39 WPs)', () => {
    // Verified umon-only Normal classes across Acts 1, 2, 3 (L90/L102 per-level), and 5.
    expect(world.byScope[1].levelsTxtUmonOnlyIds).toEqual([15, 16])
    expect(world.byScope[2].levelsTxtUmonOnlyIds).toContain(17)
    const l102 = world.byScope[3].levelById.get(102)
    expect(l102?.umonClasses).toContain(216)
    expect(l102?.monClasses).not.toContain(216)
    expect(world.byScope[5].levelsTxtUmonOnlyIds).toEqual(
      expect.arrayContaining([469, 509, 533, 545]),
    )

    // L110 Bloody Foothills has NumMon=2 with 7 candidate classes (`[453,479,492,529,575,580,605]`).
    const l110Record = world.byScope[5].levelById.get(110)
    expect(l110Record?.numMon).toBe(2)
    expect(getMonsterPoolForLevel(world.byScope[5], 110)).toEqual([
      453, 479, 492, 529, 575, 580, 605,
    ])

    // 545:baaltaunt is non-killable in MonStats.txt, 543:baalthrone is boss=0 / killable=0.
    const baalTaunt = world.byScope[5].levelsTxtMonsterClasses.find((m) => m.hcIdx === 545)
    expect(baalTaunt?.killable).toBe(false)
    const baalThrone = world.byScope[5].presetBossClasses.find((b) => b.hcIdx === 543)
    expect(baalThrone?.killable).toBe(false)

    // Global waypoints (39) and skill denominators (150 / 210 / 357).
    expect(world.waypointAreaIds).toHaveLength(39)
    expect(world.skillsSummary.classicPlayerSkills).toBe(150)
    expect(world.skillsSummary.allPlayerSkills).toBe(210)
    expect(world.skillsSummary.totalRows).toBe(357)

    // Summary formatter succeeds cleanly.
    const summary = formatNormalWorldCatalogSummary(world)
    expect(summary).toContain('Playable Normal Levels: 132')
    expect(summary).toContain('Global Normal Levels.txt Non-NPC Union: 244')
  })
})

describe('[#2067] Multi-Act Catalog Schema (act-catalog-schema.ts)', () => {
  const world = extractAllNormalCatalogData()

  it('defines all 23 catalog groups, maps each to its exact shard, and rejects invalid groups like G7', () => {
    expect(ALL_CATALOG_GROUP_IDS).toEqual([
      'G1',
      'G2',
      'G3',
      'G4',
      'G5',
      'G6',
      'A2G1',
      'A2G2',
      'A2G3',
      'A2G4',
      'A2G5',
      'A3G1',
      'A3G2',
      'A3G3',
      'A3G4',
      'A4G1',
      'A4G2',
      'A5G1',
      'A5G2',
      'A5G3',
      'A5G4',
      'A5G5',
      'COW',
    ])
    expect(ALL_CATALOG_GROUP_IDS).toHaveLength(23)

    expect(ACT_GROUP_IDS_BY_SCOPE[1]).toEqual(['G1', 'G2', 'G3', 'G4', 'G5', 'G6'])
    expect(ACT_GROUP_IDS_BY_SCOPE[2]).toEqual(['A2G1', 'A2G2', 'A2G3', 'A2G4', 'A2G5'])
    expect(ACT_GROUP_IDS_BY_SCOPE[3]).toEqual(['A3G1', 'A3G2', 'A3G3', 'A3G4'])
    expect(ACT_GROUP_IDS_BY_SCOPE[4]).toEqual(['A4G1', 'A4G2'])
    expect(ACT_GROUP_IDS_BY_SCOPE[5]).toEqual(['A5G1', 'A5G2', 'A5G3', 'A5G4', 'A5G5'])
    expect(ACT_GROUP_IDS_BY_SCOPE.cow).toEqual(['COW'])

    expect(groupToActShard('G1')).toBe('act1')
    expect(groupToActShard('G6')).toBe('act1')
    expect(groupToActShard('A2G1')).toBe('act2')
    expect(groupToActShard('A2G5')).toBe('act2')
    expect(groupToActShard('A3G4')).toBe('act3')
    expect(groupToActShard('A4G2')).toBe('act4')
    expect(groupToActShard('A5G5')).toBe('act5')
    expect(groupToActShard('COW')).toBe('cow')

    for (const invalid of ['G7', 'G0', 'A1G1', 'A2G6', 'A6G1', 'cow', '']) {
      expect(isValidCatalogGroupId(invalid)).toBe(false)
      expect(() => groupToActShard(invalid)).toThrow(ActCatalogValidationError)
    }

    expect(CATALOG_FILENAMES_BY_SCOPE).toEqual({
      1: 'act1-normal-catalog.json',
      2: 'act2-normal-catalog.json',
      3: 'act3-normal-catalog.json',
      4: 'act4-normal-catalog.json',
      5: 'act5-normal-catalog.json',
      cow: 'cow-normal-catalog.json',
    })
  })

  it('partitions all 132 Normal levels pairwise disjointly across the 23 groups (with exact A2G4/A2G5 split)', () => {
    expect(GROUP_LEVEL_PARTITION.A2G4).toEqual([74, 46])
    expect(GROUP_LEVEL_PARTITION.A2G5).toEqual([66, 67, 68, 69, 70, 71, 72, 73])
    expect(GROUP_LEVEL_PARTITION.COW).toEqual([39])

    const seen = new Map<number, string>()
    for (const group of ALL_CATALOG_GROUP_IDS) {
      const lvls = GROUP_LEVEL_PARTITION[group]
      expect(lvls.length).toBeGreaterThan(0)
      for (const lvl of lvls) {
        expect(seen.has(lvl), `Level ${String(lvl)} duplicated in ${seen.get(lvl)} and ${group}`).toBe(
          false,
        )
        seen.set(lvl, group)
      }
    }
    expect([...seen.keys()].sort((a, b) => a - b)).toEqual(world.allNormalLevelIds)
  })

  it('validates the committed Act 1, Act 2, Act 3, Act 4, Act 5, and Cow catalogs under requireComplete: true and discovers them on disk', () => {
    const doc = loadAndValidateActCatalog(DEFAULT_ACT1_CATALOG_PATH, 1, world.byScope[1], {
      requireComplete: true,
    })
    expect(doc.act).toBe(1)
    expect(doc.cells).toHaveLength(28)

    const discovered = discoverExistingActCatalogPaths()
    expect(discovered.some((d) => d.scope === 1)).toBe(true)
    const act2Entry = discovered.find((d) => d.scope === 2)
    expect(act2Entry).toBeDefined()
    const act2Doc = loadAndValidateActCatalog(act2Entry!.path, 2, world.byScope[2], {
      requireComplete: true,
    })
    expect(act2Doc.act).toBe(2)
    expect(act2Doc.cells).toHaveLength(28)

    const act3Entry = discovered.find((d) => d.scope === 3)
    expect(act3Entry).toBeDefined()
    const act3Doc = loadAndValidateActCatalog(act3Entry!.path, 3, world.byScope[3], {
      requireComplete: true,
    })
    expect(act3Doc.act).toBe(3)
    expect(act3Doc.cells).toHaveLength(30)

    const act4Entry = discovered.find((d) => d.scope === 4)
    expect(act4Entry).toBeDefined()
    const act4Doc = loadAndValidateActCatalog(act4Entry!.path, 4, world.byScope[4], {
      requireComplete: true,
    })
    expect(act4Doc.act).toBe(4)
    expect(act4Doc.cells).toHaveLength(12)

    const act5Entry = discovered.find((d) => d.scope === 5)
    expect(act5Entry).toBeDefined()
    const act5Doc = loadAndValidateActCatalog(act5Entry!.path, 5, world.byScope[5], {
      requireComplete: true,
    })
    expect(act5Doc.act).toBe(5)
    expect(act5Doc.cells).toHaveLength(29)
    const act5CoveredGroups = new Set(act5Doc.cells.map((c) => c.group))
    const act5CoveredLevels = new Set(act5Doc.cells.flatMap((c) => c.targetLevels))
    const act5CoveredMonsters = new Set(act5Doc.cells.flatMap((c) => c.expectedMonsters))
    expect(act5CoveredGroups.size).toBe(5)
    expect(act5CoveredLevels.size).toBe(24)
    expect(
      world.byScope[5].levelsTxtMonsterIds.filter((id) => act5CoveredMonsters.has(id)),
    ).toHaveLength(49)
    expect(world.byScope[5].presetBossIds.filter((id) => act5CoveredMonsters.has(id))).toHaveLength(
      7,
    )

    const cowEntry = discovered.find((d) => d.scope === 'cow')
    expect(cowEntry).toBeDefined()
    const cowCommittedDoc = loadAndValidateActCatalog(cowEntry!.path, 'cow', world.byScope.cow, {
      requireComplete: true,
    })
    expect(cowCommittedDoc.act).toBe('cow')
    expect(cowCommittedDoc.cells).toHaveLength(3)
  })

  it('supports incremental group-by-group Act 2..5 & Cow validation and enforces strict invariants', () => {
    const a2g1Cell: ActCatalogCell = {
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
    }
    const partialAct2Doc: ActCatalogDocument = {
      schemaVersion: 1,
      act: 2,
      difficulty: 0,
      excludedLevels: [133, 134, 135, 136],
      cells: [a2g1Cell],
    }

    // Passes incremental validation (default requireComplete: false).
    const validated = validateActCatalog(partialAct2Doc, 2, world.byScope[2])
    expect(validated.cells).toHaveLength(1)

    // Fails requireComplete: true because A2G2..A2G5 are not populated yet.
    expect(() =>
      validateActCatalog(partialAct2Doc, 2, world.byScope[2], { requireComplete: true }),
    ).toThrow(/missing groups/i)

    // Cow Level catalog passes requireComplete: true with 1 cell covering L39 & 391:hellbovine.
    const cowDoc: ActCatalogDocument = {
      schemaVersion: 1,
      act: 'cow',
      difficulty: 0,
      excludedLevels: [133, 134, 135, 136],
      cells: [
        {
          cellId: 'cow-secret-moo-moo-farm',
          group: 'COW',
          title: 'Transmute Cow Portal & Clear Moo Moo Farm',
          prereqSave: 'tests/fixtures/oracle/saves/k8/k8b-cow-ready.d2s',
          seed: 12345,
          difficulty: 0,
          maxFrames: 4000,
          goal: 'quest-cow-portal',
          targetLevels: [39],
          expectedMonsters: [391],
          expectedSkills: [47],
          expectedQuestMilestones: [
            {
              questWordIndex: 4,
              requiredBitsMask: 0x0800,
              milestoneId: 'cow-transmute-portal',
              description: 'Transmute Cow Portal in Rogue Encampment',
            },
          ],
          params: { primarySkillId: 47 },
        },
      ],
    }
    // A complete catalog must also list every quest milestone of its scope (SPEC §3.1): the
    // portal milestone alone leaves `cow-enter-and-clear` uncovered.
    expect(() =>
      validateActCatalog(cowDoc, 'cow', world.byScope.cow, { requireComplete: true }),
    ).toThrow(/missing quest milestones: \[cow-enter-and-clear\]/)
    // Incremental validation (default requireComplete: false) still accepts it.
    expect(validateActCatalog(cowDoc, 'cow', world.byScope.cow).cells).toHaveLength(1)

    const completeCowDoc: ActCatalogDocument = {
      ...cowDoc,
      cells: [
        {
          ...cowDoc.cells[0]!,
          expectedQuestMilestones: [
            ...cowDoc.cells[0]!.expectedQuestMilestones,
            {
              questWordIndex: 4,
              requiredBitsMask: 0x0400,
              milestoneId: 'cow-enter-and-clear',
              description: 'Kill the Cow King in Moo Moo Farm',
            },
          ],
        },
      ],
    }
    expect(
      validateActCatalog(completeCowDoc, 'cow', world.byScope.cow, { requireComplete: true }).cells,
    ).toHaveLength(1)

    // Rejects cross-group level ownership violation (`L66` belongs to A2G5, NOT A2G4).
    const wrongGroupLevelDoc: ActCatalogDocument = {
      ...partialAct2Doc,
      cells: [
        {
          ...a2g1Cell,
          cellId: 'a2g4-illegal-tomb',
          group: 'A2G4',
          goal: 'visit-and-clear-levels',
          targetLevels: [74, 66],
          expectedMonsters: [41],
          expectedQuestMilestones: [],
          params: { primarySkillId: 47 },
        },
      ],
    }
    expect(() => validateActCatalog(wrongGroupLevelDoc, 2, world.byScope[2])).toThrow(
      /does not belong to group A2G4/,
    )

    // Rejects Hell-only level `L133` in Act 5.
    const hellLevelAct5Doc = {
      schemaVersion: 1,
      act: 5 as const,
      difficulty: 0 as const,
      excludedLevels: [133, 134, 135, 136],
      cells: [
        {
          cellId: 'a5g5-illegal-uber',
          group: 'A5G5',
          title: 'Illegal Hell-only Uber level',
          prereqSave: 'tests/fixtures/oracle/saves/k8/k8b-a5-wp-wsk2.d2s',
          seed: 12345,
          difficulty: 0,
          maxFrames: 2000,
          goal: 'visit-and-clear-levels',
          targetLevels: [133],
          expectedMonsters: [],
          expectedSkills: [47],
          expectedQuestMilestones: [],
        },
      ],
    }
    expect(() => validateActCatalog(hellLevelAct5Doc, 5, world.byScope[5])).toThrow(/Hell-only/)

    // Rejects town NPC monster class (`176:atma` in Act 2).
    const npcMonsterDoc: ActCatalogDocument = {
      ...partialAct2Doc,
      cells: [{ ...a2g1Cell, expectedMonsters: [176] }],
    }
    expect(() => validateActCatalog(npcMonsterDoc, 2, world.byScope[2])).toThrow(/town NPC/)

    // Rejects unknown JSON keys on document or cell.
    expect(() =>
      validateActCatalog({ ...partialAct2Doc, extraKey: true }, 2, world.byScope[2]),
    ).toThrow(/unknown key/)

    // Rejects invalid group `'G7'`.
    const badGroupDoc = {
      ...partialAct2Doc,
      cells: [{ ...a2g1Cell, group: 'G7' }],
    }
    expect(() => validateActCatalog(badGroupDoc, 2, world.byScope[2])).toThrow(/invalid group/)
  })

  it('rejects any Act 5 cell listing Normal-unspawnable classes [575, 580, 605] in expectedMonsters', () => {
    expect([...NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE[5]].sort((a, b) => a - b)).toEqual(
      [575, 580, 605],
    )
    for (const unspawnableHcIdx of [575, 580, 605]) {
      const badAct5Doc: ActCatalogDocument = {
        schemaVersion: 1,
        act: 5,
        difficulty: 0,
        excludedLevels: [133, 134, 135, 136],
        cells: [
          {
            cellId: `a5g1-illegal-unspawnable-${String(unspawnableHcIdx)}`,
            group: 'A5G1',
            title: 'Illegal L110 Normal-unspawnable monster entry',
            prereqSave: 'tests/fixtures/oracle/saves/k8/k8b-a5-fresh.d2s',
            seed: 12345,
            difficulty: 0,
            maxFrames: 2000,
            goal: 'visit-and-clear-levels',
            targetLevels: [110],
            expectedMonsters: [unspawnableHcIdx],
            expectedSkills: [47],
            expectedQuestMilestones: [],
            params: { primarySkillId: 47 },
          },
        ],
      }
      expect(() => validateActCatalog(badAct5Doc, 5, world.byScope[5])).toThrow(
        /proven unspawnable in Normal difficulty/,
      )
      expect(() => validateActCatalog(badAct5Doc, 5)).toThrow(
        /proven unspawnable in Normal difficulty/,
      )
    }
  })

  it('pins mounted 1.13c Levels.txt proof that [575, 580, 605] appear strictly in L110 (MonDen[Normal]=0, nUMon=0)', () => {
    const mpq = getSharedMountedArchives()
    const levelsTable = parseTable(mpq.readText('data\\global\\excel\\levels.txt'))
    const monStatsTable = parseTable(mpq.readText('data\\global\\excel\\monstats.txt'))
    const monPresetTable = parseTable(mpq.readText('data\\global\\excel\\monpreset.txt'))
    const superUniquesTable = parseTable(mpq.readText('data\\global\\excel\\superuniques.txt'))

    const unspawnableIds = new Set<number>(NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE[5])
    const idByLower = new Map<string, number>()
    for (const row of monStatsTable.rows) {
      const id = textCell(row, 'Id').trim().toLowerCase()
      const hcIdx = numberCell(row, 'hcIdx', -1)
      if (id && hcIdx >= 0) idByLower.set(id, hcIdx)
    }

    // Confirm L110 itself has MonDen[Normal] === 0 and empty umon1..10.
    const l110Row = levelsTable.rows.find((row) => numberCell(row, 'Id', -1) === 110)
    expect(l110Row).toBeDefined()
    expect(numberCell(l110Row!, 'MonDen', -1)).toBe(0)
    const l110Umon = Array.from({ length: 10 }, (_v, idx) =>
      textCell(l110Row!, `umon${String(idx + 1)}`).trim(),
    ).filter((v) => v.length > 0)
    expect(l110Umon).toEqual([])

    // Across all 132 playable Normal levels (L1..L132), [575, 580, 605] appear ONLY in L110 mon1..10.
    const seenLevelsByClass = new Map<number, number[]>()
    for (const hcIdx of unspawnableIds) seenLevelsByClass.set(hcIdx, [])
    for (const row of levelsTable.rows) {
      const lvlId = numberCell(row, 'Id', -1)
      if (lvlId < 1 || lvlId > 132) continue
      for (const prefix of ['mon', 'umon'] as const) {
        for (let i = 1; i <= 10; i++) {
          const monName = textCell(row, `${prefix}${String(i)}`).trim().toLowerCase()
          if (!monName) continue
          const hcIdx = idByLower.get(monName)
          if (hcIdx !== undefined && unspawnableIds.has(hcIdx)) {
            seenLevelsByClass.get(hcIdx)!.push(lvlId)
          }
        }
      }
    }
    expect(seenLevelsByClass.get(575)).toEqual([110])
    expect(seenLevelsByClass.get(580)).toEqual([110])
    expect(seenLevelsByClass.get(605)).toEqual([110])

    // Neither MonPreset.txt nor SuperUniques.txt spawns 575, 580, or 605.
    const unspawnableNames = new Set(['sk_archer6', 'bighead6', 'quillrat6'])
    for (const row of monPresetTable.rows) {
      const place = textCell(row, 'Place').trim().toLowerCase()
      const normalized = place.startsWith('place_') ? place.slice('place_'.length) : place
      expect(unspawnableNames.has(normalized)).toBe(false)
    }
    for (const row of superUniquesTable.rows) {
      const cls = textCell(row, 'Class').trim().toLowerCase()
      expect(unspawnableNames.has(cls)).toBe(false)
    }
  })
})

describe('[#2105] Act 5 Nightmare & Hell Guest Monster Catalog Schema (act5-guest-catalog-schema.ts)', () => {
  const pool = extractAct5GuestMonsterPool()

  it('extracts exact spawnable Act 5 NM/Hell guest pool (143 nmon incl. [575,580,605] + 7 minions = 150) with cr_lancer8=617', () => {
    expect(pool.activeLevelIds).toHaveLength(20)
    expect(pool.activeLevelIds).not.toContain(109)
    expect(pool.activeLevelIds).not.toContain(120)
    expect(pool.activeLevelIds).not.toContain(121)
    expect(pool.activeLevelIds).not.toContain(132)
    expect(pool.spawnableAct5NmonIds).toHaveLength(143)
    expect(pool.normalUnspawnableUnlockedIds).toEqual([575, 580, 605])
    for (const id of ACT5_NORMAL_UNSPAWNABLE_UNLOCKED_IDS) {
      expect(pool.spawnableAct5NmonIds).toContain(id)
    }
    expect(pool.spawnableAct5NmonIds).toContain(617)
    expect(pool.spawnableAct5NmonIds).not.toContain(723)
    for (const id of ACT5_NON_SPAWNABLE_NMON_IDS) {
      expect(pool.spawnableAct5NmonIds).not.toContain(id)
      expect(pool.allRequiredGuestMonsterIds).not.toContain(id)
    }
    expect(pool.guestMinionIds).toEqual([...ACT5_GUEST_MINION_IDS])
    expect(pool.guestMinionIds).toEqual([642, 643, 644, 671, 672, 699, 700])
    expect(pool.allRequiredGuestMonsterIds).toHaveLength(150)
  })

  it('validates committed tools/oracle/act5-nm-hell-guest-catalog.json under requireComplete: true', () => {
    const doc = loadAndValidateAct5GuestCatalog(DEFAULT_ACT5_GUEST_CATALOG_PATH, pool, {
      requireComplete: true,
    })
    expect(doc.act).toBe(5)
    expect(doc.group).toBe(ACT5_GUEST_GROUP_ID)
    expect(doc.difficulties).toEqual([1, 2])
    expect(doc.cells.some((c) => c.difficulty === 1)).toBe(true)
    expect(doc.cells.some((c) => c.difficulty === 2)).toBe(true)
    const covered = new Set(doc.cells.flatMap((c) => c.expectedMonsters))
    for (const id of pool.allRequiredGuestMonsterIds) {
      expect(covered.has(id), `missing required Act 5 guest monster ${String(id)}`).toBe(true)
    }
    // Normal-only Act 5 validator remains strictly unchanged (still rejects difficulty != 0 and [575,580,605]).
    expect([...NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE[5]].sort((a, b) => a - b)).toEqual([
      575, 580, 605,
    ])
  })

  it('rejects difficulty: 0, Hell-only L133, non-spawnable 540..542, NPCs, and incomplete catalogs under requireComplete: true', () => {
    const valid = loadAndValidateAct5GuestCatalog(DEFAULT_ACT5_GUEST_CATALOG_PATH, pool, {
      requireComplete: true,
    })
    const first = valid.cells[0]!
    const badDiff = { ...valid, cells: [{ ...first, difficulty: 0 }, ...valid.cells.slice(1)] }
    expect(() => validateAct5GuestCatalog(badDiff, pool)).toThrow(Act5GuestCatalogValidationError)

    const badLevel = { ...valid, cells: [{ ...first, targetLevels: [133] }, ...valid.cells.slice(1)] }
    expect(() => validateAct5GuestCatalog(badLevel, pool)).toThrow(Act5GuestCatalogValidationError)

    for (const badMon of [540, 541, 542, 511]) {
      const badMonDoc = {
        ...valid,
        cells: [{ ...first, expectedMonsters: [...first.expectedMonsters, badMon] }, ...valid.cells.slice(1)],
      }
      expect(() => validateAct5GuestCatalog(badMonDoc, pool)).toThrow(Act5GuestCatalogValidationError)
    }

    // Missing any required monster fails requireComplete: true.
    const partialDoc: Act5GuestCatalogDocument = {
      ...valid,
      cells: valid.cells.slice(0, 2),
    }
    expect(() => validateAct5GuestCatalog(partialDoc, pool, { requireComplete: true })).toThrow(
      Act5GuestCatalogValidationError,
    )
    // Single-difficulty catalog fails requireComplete: true.
    const nmOnlyDoc: Act5GuestCatalogDocument = {
      ...valid,
      cells: valid.cells.map((c) => ({ ...c, difficulty: 1 as const })),
    }
    expect(() => validateAct5GuestCatalog(nmOnlyDoc, pool, { requireComplete: true })).toThrow(
      Act5GuestCatalogValidationError,
    )
  })
})
