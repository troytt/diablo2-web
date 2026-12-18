import { describe, expect, it } from 'vitest'
import {
  ACT1_GROUP_IDS,
  ACT1_GROUP_LEVEL_PARTITION,
  Act1CatalogValidationError,
  DEFAULT_ACT1_CATALOG_PATH,
  PINNED_K7_PREREQ_SAVES,
  loadAndValidateAct1Catalog,
  validateAct1Catalog,
  type Act1CatalogDocument,
  type Act1GroupId,
} from '../../../tools/oracle/act1-catalog-schema.ts'
import {
  ACT1_EXCLUDED_COW_LEVEL_ID,
  extractAct1CatalogData,
  getAct1MonsterPoolForLevel,
} from '../../../tools/oracle/extract-act1-catalog-data.ts'

const extracted = extractAct1CatalogData()

function cloneCatalogRaw(doc: Act1CatalogDocument): Record<string, unknown> {
  return JSON.parse(JSON.stringify(doc)) as Record<string, unknown>
}

describe('Act 1 Normal MPQ Extractor (extract-act1-catalog-data.ts)', () => {
  it('extracts exactly 38 Act 1 Normal levels (1..38) and explicitly excludes L39 Moo Moo Farm', () => {
    expect(extracted.levels.length).toBe(38)
    expect(extracted.levelIds).toEqual(Array.from({ length: 38 }, (_v, idx) => idx + 1))
    expect(extracted.levelById.has(ACT1_EXCLUDED_COW_LEVEL_ID)).toBe(false)
    expect(extracted.excludedCowLevelId).toBe(39)
    expect(extracted.excludedCowLevelName).toContain('Moo Moo Farm')
    expect(extracted.excludedCowMonsterClassIds).toEqual([391])
    expect(() => getAct1MonsterPoolForLevel(extracted, 39)).toThrow(/outside Act 1 Normal/)
  })

  it('extracts exact Act 1 Normal monster pools (56 Levels.txt + 5 preset bosses = 61) and global 644 non-NPC MonStats', () => {
    expect(extracted.act1LevelsTxtMonIds.length).toBe(54)
    expect(extracted.act1LevelsTxtUmonIds.length).toBe(54)
    expect(extracted.act1LevelsTxtMonsterIds.length).toBe(56)
    expect(extracted.act1LevelsTxtUmonOnlyIds).toEqual([15, 16])
    expect(extracted.act1LevelsTxtMonOnlyIds).toEqual([206, 207])

    // 5 preset / SuperUnique bosses not in Levels.txt L1..38 mon U umon:
    // 156:andariel, 267:bloodraven, 276:skmage_pois3 (Bone Ash), 365:griswold, 402:smith
    expect(extracted.act1PresetBossIds).toEqual([156, 267, 276, 365, 402])
    expect(extracted.act1AllHostileMonsterIds.length).toBe(61)
    expect(extracted.act1AllHostileMonsterIds).not.toContain(391)

    // Global MonStats.txt denominators
    expect(extracted.globalMonStatsSummary).toEqual({
      totalRows: 734,
      enabledRows: 703,
      enabledNonNpcRows: 644,
      npcRows: 59,
    })
    expect(extracted.globalEnabledNonNpcMonsterIdSet.size).toBe(644)
  })

  it('derives complete town NPC exclusion set from MonStats.txt (npc === 1) with zero overlap with hostile Act 1 classes', () => {
    expect(extracted.townNpcClassIds.length).toBe(59)
    const expectedAct1Npcs = [146, 147, 148, 150, 152, 154, 155, 265, 266, 270, 272]
    for (const npcId of expectedAct1Npcs) {
      expect(extracted.townNpcClassIdSet.has(npcId)).toBe(true)
    }
    for (const hostileId of extracted.act1AllHostileMonsterIds) {
      expect(extracted.townNpcClassIdSet.has(hostileId)).toBe(false)
    }
  })

  it('extracts exact Skills.txt denominators (150 classic / 210 LoD / 357 total)', () => {
    expect(extracted.skillsSummary).toEqual({
      totalRows: 357,
      allPlayerSkills: 210,
      classicPlayerSkills: 150,
    })
  })
})

describe('Act 1 Normal Content Cell Catalog (act1-normal-catalog.json)', () => {
  const catalog = loadAndValidateAct1Catalog(DEFAULT_ACT1_CATALOG_PATH, {
    extractedData: extracted,
  })

  it('partitions all 38 Act 1 Normal levels (1..38) across G1..G6 with zero gaps, zero cross-group overlaps, and excludes L39', () => {
    expect(catalog.schemaVersion).toBe(1)
    expect(catalog.act).toBe(1)
    expect(catalog.difficulty).toBe(0)
    expect(catalog.excludedLevels).toEqual([39])

    const allCoveredLevels = new Set<number>()
    const levelsByGroup = new Map<Act1GroupId, Set<number>>()
    for (const group of ACT1_GROUP_IDS) {
      levelsByGroup.set(group, new Set<number>())
    }

    for (const cell of catalog.cells) {
      const grpSet = levelsByGroup.get(cell.group)!
      for (const lvlId of cell.targetLevels) {
        expect(lvlId).not.toBe(39)
        grpSet.add(lvlId)
        allCoveredLevels.add(lvlId)
      }
    }

    for (const group of ACT1_GROUP_IDS) {
      const actual = [...levelsByGroup.get(group)!].sort((a, b) => a - b)
      const expected = [...ACT1_GROUP_LEVEL_PARTITION[group]].sort((a, b) => a - b)
      expect(actual).toEqual(expected)
    }

    // Verify pairwise disjointness across G1..G6
    for (let i = 0; i < ACT1_GROUP_IDS.length; i++) {
      for (let j = i + 1; j < ACT1_GROUP_IDS.length; j++) {
        const setA = levelsByGroup.get(ACT1_GROUP_IDS[i]!)!
        const setB = levelsByGroup.get(ACT1_GROUP_IDS[j]!)!
        for (const lvl of setA) {
          expect(setB.has(lvl)).toBe(false)
        }
      }
    }

    expect([...allCoveredLevels].sort((a, b) => a - b)).toEqual(extracted.levelIds)
  })

  it('represents all 56 Levels.txt Act 1 Normal monsters + 5 preset bosses (61 total) with zero town NPCs', () => {
    const coveredMonsters = new Set<number>()
    for (const cell of catalog.cells) {
      for (const hcIdx of cell.expectedMonsters) {
        expect(extracted.townNpcClassIdSet.has(hcIdx)).toBe(false)
        expect(hcIdx).not.toBe(391)
        coveredMonsters.add(hcIdx)
      }
    }

    const missingLevelsTxt = extracted.act1LevelsTxtMonsterIds.filter(
      (hcIdx) => !coveredMonsters.has(hcIdx),
    )
    const missingPresetBosses = extracted.act1PresetBossIds.filter(
      (hcIdx) => !coveredMonsters.has(hcIdx),
    )
    expect(missingLevelsTxt).toEqual([])
    expect(missingPresetBosses).toEqual([])
    expect([...coveredMonsters].sort((a, b) => a - b)).toEqual(extracted.act1AllHostileMonsterIds)
  })

  it('includes distinct secondary-seed cells for every single-level-exclusive >numMon level (L3, L4, L5, L6, L7, L26, L27)', () => {
    const multiSeedRequiredLevels = [3, 4, 5, 6, 7, 26, 27]
    for (const lvlId of multiSeedRequiredLevels) {
      const seedsForLevel = new Set<number>()
      for (const cell of catalog.cells) {
        if (cell.targetLevels.includes(lvlId)) {
          seedsForLevel.add(cell.seed)
        }
      }
      expect(seedsForLevel.size).toBeGreaterThanOrEqual(2)
    }
  })

  it('covers all 6 Act 1 quests and all 19 milestones with DLL-verified Woo! word indices and bitmasks', () => {
    const milestones = catalog.cells.flatMap((cell) => cell.expectedQuestMilestones)
    expect(milestones.length).toBe(19)

    const questGoalsPresent = new Set(
      catalog.cells.filter((c) => c.goal.startsWith('quest-a1q')).map((c) => c.goal),
    )
    expect(questGoalsPresent).toEqual(
      new Set([
        'quest-a1q1-den-of-evil',
        'quest-a1q2-blood-raven',
        'quest-a1q3-search-for-cain',
        'quest-a1q4-forgotten-tower',
        'quest-a1q5-tools-of-the-trade',
        'quest-a1q6-andariel-and-act2',
      ]),
    )

    // Verify exact D2Game.dll 0x6FD2DBF0 word mapping:
    // Word 1=A1Q1(3), Word 2=A1Q2(3), Word 3=A1Q5(3), Word 4=A1Q3(5), Word 5=A1Q4(2), Word 6=A1Q6(2), Word 7=Act2(1)
    const countByWord = new Map<number, number>()
    for (const ms of milestones) {
      countByWord.set(ms.questWordIndex, (countByWord.get(ms.questWordIndex) ?? 0) + 1)
    }
    expect(countByWord.get(1)).toBe(3)
    expect(countByWord.get(2)).toBe(3)
    expect(countByWord.get(3)).toBe(3)
    expect(countByWord.get(4)).toBe(5)
    expect(countByWord.get(5)).toBe(2)
    expect(countByWord.get(6)).toBe(2)
    expect(countByWord.get(7)).toBe(1)
  })

  it('retains existing Sorceress and Paladin combat skills from the 13 manual recordings and validates all skill IDs', () => {
    const allSkills = new Set<number>()
    for (const cell of catalog.cells) {
      for (const skillId of cell.expectedSkills) {
        expect(extracted.validSkillIdSet.has(skillId)).toBe(true)
        allSkills.add(skillId)
      }
    }
    // Sorceress core elemental skills (Fire Ball=47, Chain Lightning=53, Frozen Orb=64, Blizzard=59, Glacial Spike=55)
    for (const sorSkill of [36, 38, 39, 44, 45, 47, 49, 53, 55, 59, 64]) {
      expect(allSkills.has(sorSkill)).toBe(true)
    }
    // Paladin aura + combat skills (Might=98, Zeal=106, Concentration=113, Fanaticism=122)
    for (const palSkill of [98, 106, 113, 122]) {
      expect(allSkills.has(palSkill)).toBe(true)
    }
  })

  it('syntactically accepts all 7 pinned K7 prerequisite save filenames without touching the filesystem', () => {
    expect(PINNED_K7_PREREQ_SAVES.length).toBe(7)
    for (const pinnedPath of PINNED_K7_PREREQ_SAVES) {
      const cloned = cloneCatalogRaw(catalog)
      const cells = cloned.cells as Record<string, unknown>[]
      cells[0] = { ...cells[0]!, prereqSave: pinnedPath }
      const validated = validateAct1Catalog(cloned)
      expect(validated.cells[0]!.prereqSave).toBe(pinnedPath)
    }
  })
})

describe('Strict Schema Negative Tests (Zero Silent Defaults)', () => {
  const validCatalog = loadAndValidateAct1Catalog(DEFAULT_ACT1_CATALOG_PATH)

  it('rejects unknown top-level, cell, milestone, and params keys', () => {
    const badTop = { ...cloneCatalogRaw(validCatalog), extraTopField: true }
    expect(() => validateAct1Catalog(badTop)).toThrow(Act1CatalogValidationError)

    const badCellDoc = cloneCatalogRaw(validCatalog)
    const cellsA = badCellDoc.cells as Record<string, unknown>[]
    cellsA[0] = { ...cellsA[0]!, undocumentedFlag: 123 }
    expect(() => validateAct1Catalog(badCellDoc)).toThrow(/unknown key "undocumentedFlag"/)

    const badMilestoneDoc = cloneCatalogRaw(validCatalog)
    const cellsB = badMilestoneDoc.cells as Record<string, unknown>[]
    const q1Cell = cellsB.find((c) => c.cellId === 'g1-a1q1-den-of-evil')!
    const q1Milestones = q1Cell.expectedQuestMilestones as Record<string, unknown>[]
    q1Milestones[0] = { ...q1Milestones[0]!, bogusKey: 'nope' }
    expect(() => validateAct1Catalog(badMilestoneDoc)).toThrow(/unknown key "bogusKey"/)

    const badParamDoc = cloneCatalogRaw(validCatalog)
    const cellsC = badParamDoc.cells as Record<string, unknown>[]
    const c0 = cellsC[0]!
    c0.params = { ...(c0.params as Record<string, unknown>), rogueParam: true }
    expect(() => validateAct1Catalog(badParamDoc)).toThrow(/unknown key "rogueParam"/)
  })

  it('rejects valid param keys when attached to the wrong goal', () => {
    const crossGoalDoc = cloneCatalogRaw(validCatalog)
    const cells = crossGoalDoc.cells as Record<string, unknown>[]
    const q1Cell = cells.find((c) => c.cellId === 'g1-a1q1-den-of-evil')!
    q1Cell.params = { primarySkillId: 47, imbueItemCode: 'cap' }
    expect(() => validateAct1Catalog(crossGoalDoc)).toThrow(/unknown key "imbueItemCode"/)

    const crossGoalDoc2 = cloneCatalogRaw(validCatalog)
    const cells2 = crossGoalDoc2.cells as Record<string, unknown>[]
    cells2[0] = {
      ...cells2[0]!,
      params: { clearRoomsPerLevel: 2, travelToAct2: true },
    }
    expect(() => validateAct1Catalog(crossGoalDoc2)).toThrow(/unknown key "travelToAct2"/)
  })

  it('explicitly rejects Level 39 (Moo Moo Farm), out-of-range levels, and cross-group levels', () => {
    const cowDoc = cloneCatalogRaw(validCatalog)
    const cellsCow = cowDoc.cells as Record<string, unknown>[]
    cellsCow[0] = { ...cellsCow[0]!, targetLevels: [1, 39] }
    expect(() => validateAct1Catalog(cowDoc)).toThrow(/Level 39.*excluded/)

    const highLevelDoc = cloneCatalogRaw(validCatalog)
    const cellsHigh = highLevelDoc.cells as Record<string, unknown>[]
    cellsHigh[0] = { ...cellsHigh[0]!, targetLevels: [40] }
    expect(() => validateAct1Catalog(highLevelDoc)).toThrow(/integer in \[1, 38\]/)

    const wrongGroupDoc = cloneCatalogRaw(validCatalog)
    const cellsWrongGrp = wrongGroupDoc.cells as Record<string, unknown>[]
    cellsWrongGrp[0] = { ...cellsWrongGrp[0]!, group: 'G1', targetLevels: [37] }
    expect(() => validateAct1Catalog(wrongGroupDoc)).toThrow(/does not belong to group G1/)
  })

  it('rejects missing required fields, duplicate cellIds, invalid seeds, and bad prereqSave paths', () => {
    const missingSkillsDoc = cloneCatalogRaw(validCatalog)
    const cellsMissing = missingSkillsDoc.cells as Record<string, unknown>[]
    const { expectedSkills: _omitted, ...withoutSkills } = cellsMissing[0]!
    void _omitted
    cellsMissing[0] = withoutSkills
    expect(() => validateAct1Catalog(missingSkillsDoc)).toThrow(/expectedSkills/)

    const dupCellDoc = cloneCatalogRaw(validCatalog)
    const cellsDup = dupCellDoc.cells as Record<string, unknown>[]
    cellsDup[1] = { ...cellsDup[1]!, cellId: cellsDup[0]!.cellId }
    expect(() => validateAct1Catalog(dupCellDoc)).toThrow(/duplicate cellId/)

    const badSeedDoc = cloneCatalogRaw(validCatalog)
    const cellsBadSeed = badSeedDoc.cells as Record<string, unknown>[]
    cellsBadSeed[0] = { ...cellsBadSeed[0]!, seed: 0 }
    expect(() => validateAct1Catalog(badSeedDoc)).toThrow(/seed/)

    const floatSeedDoc = cloneCatalogRaw(validCatalog)
    const cellsFloatSeed = floatSeedDoc.cells as Record<string, unknown>[]
    cellsFloatSeed[0] = { ...cellsFloatSeed[0]!, seed: 123.45 }
    expect(() => validateAct1Catalog(floatSeedDoc)).toThrow(/seed/)

    const unpinnedK7SaveDoc = cloneCatalogRaw(validCatalog)
    const cellsBadSave = unpinnedK7SaveDoc.cells as Record<string, unknown>[]
    cellsBadSave[0] = {
      ...cellsBadSave[0]!,
      prereqSave: 'tests/fixtures/oracle/saves/k7/k7-a1-unpinned.d2s',
    }
    expect(() => validateAct1Catalog(unpinnedK7SaveDoc)).toThrow(/unpinned K7 save/)

    const traversalSaveDoc = cloneCatalogRaw(validCatalog)
    const cellsTraversal = traversalSaveDoc.cells as Record<string, unknown>[]
    cellsTraversal[0] = {
      ...cellsTraversal[0]!,
      prereqSave: '../tests/fixtures/oracle/saves/k7/k7-a1-fresh.d2s',
    }
    expect(() => validateAct1Catalog(traversalSaveDoc)).toThrow(/invalid prereqSave/)
  })

  it('rejects town NPCs in expectedMonsters, invalid questWordIndex, and unreferenced primarySkillId', () => {
    const npcDoc = cloneCatalogRaw(validCatalog)
    const cellsNpc = npcDoc.cells as Record<string, unknown>[]
    cellsNpc[0] = { ...cellsNpc[0]!, expectedMonsters: [5, 148] }
    expect(() => validateAct1Catalog(npcDoc, { extractedData: extracted })).toThrow(
      /town NPC hcIdx 148/,
    )

    const badWordDoc = cloneCatalogRaw(validCatalog)
    const cellsWord = badWordDoc.cells as Record<string, unknown>[]
    const q1 = cellsWord.find((c) => c.cellId === 'g1-a1q1-den-of-evil')!
    const q1Ms = q1.expectedQuestMilestones as Record<string, unknown>[]
    q1Ms[0] = { ...q1Ms[0]!, questWordIndex: 8 }
    expect(() => validateAct1Catalog(badWordDoc)).toThrow(/not an Act 1 Normal quest word/)

    const badPrimarySkillDoc = cloneCatalogRaw(validCatalog)
    const cellsSkill = badPrimarySkillDoc.cells as Record<string, unknown>[]
    cellsSkill[0] = {
      ...cellsSkill[0]!,
      expectedSkills: [36, 47],
      params: { clearRoomsPerLevel: 2, primarySkillId: 64 },
    }
    expect(() => validateAct1Catalog(badPrimarySkillDoc)).toThrow(
      /primarySkillId.*must be included in expectedSkills/,
    )
  })
})
