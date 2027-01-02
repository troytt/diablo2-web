/**
 * `#2069` (`[K8a-3]`) unit tests for the Act 2 Normal catalog (`tools/oracle/act2-normal-catalog.json`),
 * Act 2 level graph (`findAct2LevelPath`), and Act 2 bot goal runner registration (`goals-act2.ts`).
 */

import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  GROUP_LEVEL_PARTITION,
  loadAndValidateActCatalog,
} from '../../../tools/oracle/act-catalog-schema.ts'
import {
  findAct2LevelPath,
  resolveCatalogGoalRunner,
  runAct2CatalogGoal,
} from '../../../tools/oracle/bot/index.ts'
import {
  extractActCatalogData,
  getMonsterPoolForLevel,
} from '../../../tools/oracle/extract-act-catalog-data.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const ACT2_CATALOG_PATH = resolve(REPO_ROOT, 'tools/oracle/act2-normal-catalog.json')

describe('[#2069/#2070/#2071/#2072/#2073] Act 2 Normal catalog & bot goals (A2G1..A2G5 COMPLETE)', () => {
  const act2Data = extractActCatalogData(2, 0)

  it('validates tools/oracle/act2-normal-catalog.json under requireComplete: true (35/35 levels, 58/58 monsters + 4 bosses, all grounded quests)', () => {
    const doc = loadAndValidateActCatalog(ACT2_CATALOG_PATH, 2, act2Data, {
      requireComplete: true,
    })
    expect(doc.act).toBe(2)
    expect(doc.cells).toHaveLength(28)
  })

  it('validates tools/oracle/act2-normal-catalog.json and covers 100% of A2G1 levels, monsters, and A2Q1 milestones', () => {
    const doc = loadAndValidateActCatalog(ACT2_CATALOG_PATH, 2, act2Data, {
      requireComplete: true,
    })
    expect(doc.act).toBe(2)

    const a2g1Cells = doc.cells.filter((c) => c.group === 'A2G1')
    expect(a2g1Cells.length).toBeGreaterThanOrEqual(5)

    // 7/7 A2G1 levels covered.
    const coveredLevels = new Set<number>()
    for (const c of a2g1Cells) {
      for (const lvl of c.targetLevels) coveredLevels.add(lvl)
    }
    expect([...coveredLevels].sort((a, b) => a - b)).toEqual(
      [...GROUP_LEVEL_PARTITION.A2G1].sort((a, b) => a - b),
    )

    // 100% of A2G1 Normal Levels.txt mon ∪ umon pool + 229:radament covered.
    const expectedMonPool = new Set<number>([229])
    for (const lvl of GROUP_LEVEL_PARTITION.A2G1) {
      for (const cls of getMonsterPoolForLevel(act2Data, lvl)) expectedMonPool.add(cls)
    }
    const coveredMons = new Set<number>()
    for (const c of a2g1Cells) {
      for (const cls of c.expectedMonsters) coveredMons.add(cls)
    }
    for (const cls of expectedMonPool) {
      expect(coveredMons.has(cls), `A2G1 catalog missing monster class ${String(cls)}`).toBe(true)
    }

    // All 3 A2Q1 milestones listed.
    const milestones = new Set<string>()
    for (const c of a2g1Cells) {
      for (const m of c.expectedQuestMilestones) milestones.add(m.milestoneId)
    }
    expect([...milestones].sort()).toEqual([
      'a2q1-atma-reward',
      'a2q1-kill-radament',
      'a2q1-use-book',
    ])
  })

  it('covers 100% of A2G2 levels, Normal Levels.txt monsters, preset boss 284:maggotqueen1, and A2Q2 stages', () => {
    const doc = loadAndValidateActCatalog(ACT2_CATALOG_PATH, 2, act2Data)
    const a2g2Cells = doc.cells.filter((c) => c.group === 'A2G2')
    expect(a2g2Cells.length).toBeGreaterThanOrEqual(7)

    // 8/8 A2G2 levels covered.
    const coveredLevels = new Set<number>()
    for (const c of a2g2Cells) {
      for (const lvl of c.targetLevels) coveredLevels.add(lvl)
    }
    expect([...coveredLevels].sort((a, b) => a - b)).toEqual(
      [...GROUP_LEVEL_PARTITION.A2G2].sort((a, b) => a - b),
    )

    // 100% of A2G2 Normal Levels.txt mon ∪ umon pool + 284:maggotqueen1 covered.
    const expectedMonPool = new Set<number>([284])
    for (const lvl of GROUP_LEVEL_PARTITION.A2G2) {
      for (const cls of getMonsterPoolForLevel(act2Data, lvl)) expectedMonPool.add(cls)
    }
    const coveredMons = new Set<number>()
    for (const c of a2g2Cells) {
      for (const cls of c.expectedMonsters) coveredMons.add(cls)
    }
    for (const cls of expectedMonPool) {
      expect(coveredMons.has(cls), `A2G2 catalog missing monster class ${String(cls)}`).toBe(true)
    }

    // Both A2Q2 Milestone 1-2 stages present and leave expectedQuestMilestones empty (Option A item evidence).
    const a2q2Cells = a2g2Cells.filter((c) => c.goal === 'quest-a2q2-horadric-staff')
    expect(a2q2Cells.map((c) => c.params?.stage).sort()).toEqual(['acquire-cube', 'acquire-staff'])
    for (const c of a2q2Cells) {
      expect(c.expectedQuestMilestones).toEqual([])
    }
  })

  it('covers 100% of A2G3 levels, Normal Levels.txt monsters, A2Q3 full chain, and A2Q4 Harem-to-Arcane entry', () => {
    const doc = loadAndValidateActCatalog(ACT2_CATALOG_PATH, 2, act2Data)
    const a2g3Cells = doc.cells.filter((c) => c.group === 'A2G3')
    expect(a2g3Cells.length).toBeGreaterThanOrEqual(8)

    // 10/10 A2G3 levels covered strictly without stealing L74 (owned by A2G4).
    const coveredLevels = new Set<number>()
    for (const c of a2g3Cells) {
      for (const lvl of c.targetLevels) coveredLevels.add(lvl)
    }
    expect([...coveredLevels].sort((a, b) => a - b)).toEqual(
      [...GROUP_LEVEL_PARTITION.A2G3].sort((a, b) => a - b),
    )

    // 100% of A2G3 Normal Levels.txt mon ∪ umon pool covered.
    const expectedMonPool = new Set<number>()
    for (const lvl of GROUP_LEVEL_PARTITION.A2G3) {
      for (const cls of getMonsterPoolForLevel(act2Data, lvl)) expectedMonPool.add(cls)
    }
    const coveredMons = new Set<number>()
    for (const c of a2g3Cells) {
      for (const cls of c.expectedMonsters) coveredMons.add(cls)
    }
    for (const cls of expectedMonPool) {
      expect(coveredMons.has(cls), `A2G3 catalog missing monster class ${String(cls)}`).toBe(true)
    }

    // All 3 grounded A2Q3 milestones + both grounded A2Q4 milestones (drognan-jerhyn + enter-arcane) listed (unsourced a2q2-acquire-amulet excluded).
    const milestones = new Set<string>()
    for (const c of a2g3Cells) {
      for (const m of c.expectedQuestMilestones) milestones.add(m.milestoneId)
    }
    expect([...milestones].sort()).toEqual([
      'a2q3-drognan-complete',
      'a2q3-enter-eclipse',
      'a2q3-smash-altar',
      'a2q4-drognan-jerhyn',
      'a2q4-enter-arcane',
    ])

    // Harem traversal guard: A2Q4 cell must NOT set startWaypointAreaId=52 and must include L50..L54.
    const a2q4Cell = a2g3Cells.find((c) => c.goal === 'quest-a2q4-arcane-sanctuary')
    expect(a2q4Cell).toBeDefined()
    expect(a2q4Cell!.params?.startWaypointAreaId).toBeUndefined()
    expect(a2q4Cell!.targetLevels).toEqual([50, 51, 52, 53, 54])
  })

  it('covers 100% of A2G4 levels (strictly disjoint from A2G5), Normal monsters, 250:summoner, A2Q4 Horazon Journal & A2Q5 full chain', () => {
    const doc = loadAndValidateActCatalog(ACT2_CATALOG_PATH, 2, act2Data)
    const a2g4Cells = doc.cells.filter((c) => c.group === 'A2G4')
    expect(a2g4Cells.length).toBeGreaterThanOrEqual(4)

    // 2/2 A2G4 levels covered strictly without touching A2G5 L66..L73.
    const coveredLevels = new Set<number>()
    for (const c of a2g4Cells) {
      for (const lvl of c.targetLevels) coveredLevels.add(lvl)
    }
    expect([...coveredLevels].sort((a, b) => a - b)).toEqual(
      [...GROUP_LEVEL_PARTITION.A2G4].sort((a, b) => a - b),
    )

    // 100% of A2G4 Normal Levels.txt mon ∪ umon pool + 250:summoner covered.
    const expectedMonPool = new Set<number>([250])
    for (const lvl of GROUP_LEVEL_PARTITION.A2G4) {
      for (const cls of getMonsterPoolForLevel(act2Data, lvl)) expectedMonPool.add(cls)
    }
    const coveredMons = new Set<number>()
    for (const c of a2g4Cells) {
      for (const cls of c.expectedMonsters) coveredMons.add(cls)
    }
    for (const cls of expectedMonPool) {
      expect(coveredMons.has(cls), `A2G4 catalog missing monster class ${String(cls)}`).toBe(true)
    }

    // All 3 grounded A2G4 milestones listed (A2Q4 Milestone 3 + A2Q5 2/2).
    const milestones = new Set<string>()
    for (const c of a2g4Cells) {
      for (const m of c.expectedQuestMilestones) milestones.add(m.milestoneId)
    }
    expect([...milestones].sort()).toEqual([
      'a2q4-horazons-journal',
      'a2q5-kill-summoner',
      'a2q5-town-complete',
    ])
  })

  it('covers 100% of A2G5 levels (strictly disjoint L66..L73), Normal monsters, 211:duriel, A2Q2 Orifice & A2Q6 full chain', () => {
    const doc = loadAndValidateActCatalog(ACT2_CATALOG_PATH, 2, act2Data, {
      requireComplete: true,
    })
    const a2g5Cells = doc.cells.filter((c) => c.group === 'A2G5')
    expect(a2g5Cells.length).toBeGreaterThanOrEqual(4)

    // 8/8 A2G5 levels covered strictly within L66..L73 (never L46 or L75).
    const coveredLevels = new Set<number>()
    for (const c of a2g5Cells) {
      for (const lvl of c.targetLevels) coveredLevels.add(lvl)
    }
    expect([...coveredLevels].sort((a, b) => a - b)).toEqual(
      [...GROUP_LEVEL_PARTITION.A2G5].sort((a, b) => a - b),
    )

    // 100% of A2G5 Normal Levels.txt mon ∪ umon pool + 211:duriel covered.
    const expectedMonPool = new Set<number>([211])
    for (const lvl of GROUP_LEVEL_PARTITION.A2G5) {
      for (const cls of getMonsterPoolForLevel(act2Data, lvl)) expectedMonPool.add(cls)
    }
    const coveredMons = new Set<number>()
    for (const c of a2g5Cells) {
      for (const cls of c.expectedMonsters) coveredMons.add(cls)
    }
    for (const cls of expectedMonPool) {
      expect(coveredMons.has(cls), `A2G5 catalog missing monster class ${String(cls)}`).toBe(true)
    }

    // All 6 grounded A2G5 milestones listed (A2Q2 Transmute Staff + Open Orifice + A2Q6 4/4).
    const milestones = new Set<string>()
    for (const c of a2g5Cells) {
      for (const m of c.expectedQuestMilestones) milestones.add(m.milestoneId)
    }
    expect([...milestones].sort()).toEqual([
      'a2q2-open-orifice',
      'a2q2-transmute-staff',
      'a2q6-kill-duriel',
      'a2q6-meshif-talk-and-sail',
      'a2q6-talk-jerhyn',
      'a2q6-talk-tyrael',
    ])
  })

  it('computes shortest Act 2 level graph paths via findAct2LevelPath', () => {
    const dests = (from: number, to: number): number[] | null => {
      const edges = findAct2LevelPath(from, to)
      return edges === null ? null : edges.map((e) => e.to)
    }
    expect(dests(40, 40)).toEqual([])
    expect(dests(40, 41)).toEqual([41])
    expect(dests(40, 49)).toEqual([47, 48, 49])
    expect(dests(40, 59)).toEqual([41, 55, 59])
    expect(dests(42, 60)).toEqual([56, 57, 60])
    expect(dests(43, 64)).toEqual([62, 63, 64])
    expect(dests(40, 54)).toEqual([50, 51, 52, 53, 54])
    // L54 -> L74 is portal-only (Obj 298 Arcane Portal), intentionally excluded from outdoor/warp BFS.
    expect(dests(40, 74)).toBeNull()
    expect(dests(49, 40)).toEqual([48, 47, 40])
    expect(dests(40, 999)).toBeNull()
  })

  it('registers Act 2 runners in goal-registry.ts without colliding with Act 1', () => {
    const doc = loadAndValidateActCatalog(ACT2_CATALOG_PATH, 2, act2Data)
    const visitCell = doc.cells.find((c) => c.goal === 'visit-and-clear-levels')
    const radamentCell = doc.cells.find((c) => c.goal === 'quest-a2q1-radaments-lair')
    const staffCell = doc.cells.find((c) => c.goal === 'quest-a2q2-horadric-staff')
    const taintedSunCell = doc.cells.find((c) => c.goal === 'quest-a2q3-tainted-sun')
    const arcaneCell = doc.cells.find((c) => c.goal === 'quest-a2q4-arcane-sanctuary')
    const summonerCell = doc.cells.find((c) => c.goal === 'quest-a2q5-the-summoner')
    const sevenTombsCell = doc.cells.find((c) => c.goal === 'quest-a2q6-seven-tombs-and-act3')
    expect(visitCell).toBeDefined()
    expect(radamentCell).toBeDefined()
    expect(staffCell).toBeDefined()
    expect(taintedSunCell).toBeDefined()
    expect(arcaneCell).toBeDefined()
    expect(summonerCell).toBeDefined()
    expect(sevenTombsCell).toBeDefined()
    expect(resolveCatalogGoalRunner(visitCell!)).toBe(runAct2CatalogGoal)
    expect(resolveCatalogGoalRunner(radamentCell!)).toBe(runAct2CatalogGoal)
    expect(resolveCatalogGoalRunner(staffCell!)).toBe(runAct2CatalogGoal)
    expect(resolveCatalogGoalRunner(taintedSunCell!)).toBe(runAct2CatalogGoal)
    expect(resolveCatalogGoalRunner(arcaneCell!)).toBe(runAct2CatalogGoal)
    expect(resolveCatalogGoalRunner(summonerCell!)).toBe(runAct2CatalogGoal)
    expect(resolveCatalogGoalRunner(sevenTombsCell!)).toBe(runAct2CatalogGoal)
  })
})
