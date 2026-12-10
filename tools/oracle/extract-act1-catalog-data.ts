import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_NODE_MPQ_DIR,
  getSharedMountedArchives,
  mountNodeArchives,
} from '../../src/baker/mpq-archive-source.ts'
import { numberCell, parseTable, textCell } from '../../src/common/items/tables.ts'

export const ACT1_NORMAL_MIN_LEVEL_ID = 1
export const ACT1_NORMAL_MAX_LEVEL_ID = 38
export const ACT1_EXCLUDED_COW_LEVEL_ID = 39

export interface Act1MonsterClassRecord {
  readonly hcIdx: number
  readonly id: string
  readonly nameStr: string
  readonly ai: string
  readonly npc: boolean
  readonly enabled: boolean
  readonly boss: boolean
  readonly source: 'levels-mon' | 'levels-umon' | 'levels-both' | 'preset-boss' | 'other'
}

export interface Act1LevelPoolRecord {
  readonly id: number
  readonly name: string
  readonly act: number
  readonly waypoint: number | null
  readonly numMon: number
  /** Distinct non-NPC `hcIdx` values from `Levels.txt` `mon1..10`, sorted ascending. */
  readonly monClasses: readonly number[]
  /** Distinct non-NPC `hcIdx` values from `Levels.txt` `umon1..10`, sorted ascending. */
  readonly umonClasses: readonly number[]
  /** Distinct non-NPC `hcIdx` values from `mon1..10 ∪ umon1..10`, sorted ascending. */
  readonly allClasses: readonly number[]
}

export interface Act1SuperUniqueRecord {
  readonly superUniqueIdx: number
  readonly name: string
  readonly className: string
  readonly monHcIdx: number
}

export interface Act1SkillRecord {
  readonly id: number
  readonly name: string
  readonly charClass: string
}

export interface Act1QuestWordDescriptor {
  readonly questWordIndex: number
  readonly questCode: string
  readonly name: string
  readonly dllInitVa: string
  readonly note: string
}

/**
 * Authoritative Act 1 Normal `Woo!` quest word mapping verified from `D2Game.dll`
 * `.data` quest descriptor table `0x6FD2DBF0` (`src/d2kern-113c/game/quests-join-113c.ts`).
 *
 * Note the well-known 1.13c word ordering quirk: Word 3 is A1Q5 (Tools of the Trade / Malus),
 * Word 4 is A1Q3 (The Search for Cain), and Word 5 is A1Q4 (The Forgotten Tower).
 */
export const ACT1_QUEST_WORD_MAP: readonly Act1QuestWordDescriptor[] = [
  {
    questWordIndex: 1,
    questCode: 'A1Q1',
    name: 'Den of Evil',
    dllInitVa: '0x6FC85990',
    note: 'bit 4 (0x0010) entered Den; bit 1+13 (0x2002) cleared Den reward pending; bit 0+13 (0x2001) Akara +1 skill point reward granted',
  },
  {
    questWordIndex: 2,
    questCode: 'A1Q2',
    name: "Sisters' Burial Grounds",
    dllInitVa: '0x6FC89130',
    note: 'bit 4 (0x0010) entered Burial Grounds; bit 1+13 (0x2002) Blood Raven killed; bit 0+13 (0x2001) Kashya Rogue Scout merc granted',
  },
  {
    questWordIndex: 3,
    questCode: 'A1Q5',
    name: 'Tools of the Trade',
    dllInitVa: '0x6FC87210',
    note: 'bit 6 (0x0040) Horadric Malus picked up; bit 1+13 (0x2002) Malus turned in to Charsi (imbue pending); bit 0+13 (0x2001) Charsi Imbue completed',
  },
  {
    questWordIndex: 4,
    questCode: 'A1Q3',
    name: 'The Search for Cain',
    dllInitVa: '0x6FC887D0',
    note: 'bit 3 (0x0008) Inifuss scroll obtained / decoded; bit 4 (0x0010) Cairn Stones activated; bit 1+13 (0x2002) Cain rescued from Gibbet; bit 0+13 (0x2001) Akara ring reward granted',
  },
  {
    questWordIndex: 5,
    questCode: 'A1Q4',
    name: 'The Forgotten Tower',
    dllInitVa: '0x6FC89200',
    note: 'bit 2 (0x0004) Moldy Tome read or Forgotten Tower entered; bit 0+13 (0x2001) Countess killed & tower chest burst triggered',
  },
  {
    questWordIndex: 6,
    questCode: 'A1Q6',
    name: 'Sisters to the Slaughter',
    dllInitVa: '0x6FC88060',
    note: 'bit 1+13 (0x2002) Andariel killed in Catacombs L4; bit 0+13 (0x2001) Warriv dialogue completed (travel east unlocked)',
  },
  {
    questWordIndex: 7,
    questCode: 'A2P0',
    name: 'Act 2 Unlocked / Travel East',
    dllInitVa: '0x6FC56890',
    note: 'bit 0+13 (0x2001) Warriv travelToAct(6, 0x28) executed and player transitioned to L40 Lut Gholein',
  },
  {
    questWordIndex: 41,
    questCode: 'A1Q1-RESPEC',
    name: 'Akara Skill/Stat Respec',
    dllInitVa: '0x6FC82FA0',
    note: 'Word 0x29: bit 1+13 (0x2002) unlocked alongside A1Q1 completion; bit 0 (0x0001) respec consumed',
  },
]

export interface GlobalMonStatsSummary {
  readonly totalRows: number
  readonly enabledRows: number
  readonly enabledNonNpcRows: number
  readonly npcRows: number
}

export interface SkillsSummary {
  readonly totalRows: number
  readonly allPlayerSkills: number
  readonly classicPlayerSkills: number
}

export interface Act1ExtractedCatalogData {
  readonly mpqDir: string
  readonly levels: readonly Act1LevelPoolRecord[]
  readonly levelById: ReadonlyMap<number, Act1LevelPoolRecord>
  readonly levelIds: readonly number[]
  readonly excludedCowLevelId: number
  readonly excludedCowLevelName: string
  readonly excludedCowMonsterClassIds: readonly number[]
  readonly act1LevelsTxtMonIds: readonly number[]
  readonly act1LevelsTxtUmonIds: readonly number[]
  readonly act1LevelsTxtMonOnlyIds: readonly number[]
  readonly act1LevelsTxtUmonOnlyIds: readonly number[]
  readonly act1LevelsTxtMonsterClasses: readonly Act1MonsterClassRecord[]
  readonly act1LevelsTxtMonsterIds: readonly number[]
  readonly act1PresetBossClasses: readonly Act1MonsterClassRecord[]
  readonly act1PresetBossIds: readonly number[]
  readonly act1AllHostileMonsterClasses: readonly Act1MonsterClassRecord[]
  readonly act1AllHostileMonsterIds: readonly number[]
  readonly act1SuperUniques: readonly Act1SuperUniqueRecord[]
  readonly townNpcClassIds: readonly number[]
  readonly townNpcClassIdSet: ReadonlySet<number>
  readonly monsterByHcIdx: ReadonlyMap<number, Act1MonsterClassRecord>
  readonly globalMonStatsSummary: GlobalMonStatsSummary
  readonly globalEnabledNonNpcMonsterIdSet: ReadonlySet<number>
  readonly skillsSummary: SkillsSummary
  readonly skillById: ReadonlyMap<number, Act1SkillRecord>
  readonly validSkillIdSet: ReadonlySet<number>
  readonly act1QuestWordMap: readonly Act1QuestWordDescriptor[]
}

const CLASSIC_CHAR_CLASSES = new Set(['ama', 'sor', 'nec', 'pal', 'bar'])
const ALL_PLAYER_CHAR_CLASSES = new Set(['ama', 'sor', 'nec', 'pal', 'bar', 'dru', 'ass'])

function sortNumsAsc(values: Iterable<number>): number[] {
  return [...values].sort((a, b) => a - b)
}

function readUniqueLevelColumnMonsters(
  row: Readonly<Record<string, string>>,
  prefix: 'mon' | 'umon',
  monByIdLower: ReadonlyMap<string, Act1MonsterClassRecord>,
  levelId: number,
): number[] {
  const found = new Set<number>()
  for (let i = 1; i <= 10; i++) {
    const rawName = textCell(row, `${prefix}${String(i)}`).trim()
    if (!rawName) continue
    const rec = monByIdLower.get(rawName.toLowerCase())
    if (!rec) {
      throw new Error(
        `Levels.txt level ${String(levelId)} references unknown ${prefix}${String(i)}="${rawName}" not found in MonStats.txt`,
      )
    }
    if (rec.npc) continue
    found.add(rec.hcIdx)
  }
  return sortNumsAsc(found)
}

/**
 * Deterministically extracts all Act 1 Normal (Levels 1..38, excluding L39 Moo Moo Farm)
 * levels, monster pools, preset/SuperUnique bosses, town NPC exclusion set, global MonStats
 * denominators, and Skills.txt denominators directly from the live 1.13c MPQ archives.
 */
export function extractAct1CatalogData(mpqDir = DEFAULT_NODE_MPQ_DIR): Act1ExtractedCatalogData {
  const archives =
    mpqDir === DEFAULT_NODE_MPQ_DIR ? getSharedMountedArchives(mpqDir) : mountNodeArchives(mpqDir)

  const levelsTable = parseTable(archives.readText('data\\global\\excel\\Levels.txt'))
  const monStatsTable = parseTable(archives.readText('data\\global\\excel\\MonStats.txt'))
  const monPresetTable = parseTable(archives.readText('data\\global\\excel\\MonPreset.txt'))
  const superUniquesTable = parseTable(archives.readText('data\\global\\excel\\SuperUniques.txt'))
  const skillsTable = parseTable(archives.readText('data\\global\\excel\\Skills.txt'))

  // 1. Parse MonStats.txt (skipping blank lines and Expansion separator rows).
  const monByIdLower = new Map<string, Act1MonsterClassRecord>()
  const monsterByHcIdx = new Map<number, Act1MonsterClassRecord>()
  const townNpcClassIdSet = new Set<number>()
  const globalEnabledNonNpcMonsterIdSet = new Set<number>()
  let totalRows = 0
  let enabledRows = 0
  let enabledNonNpcRows = 0
  let npcRows = 0

  for (const row of monStatsTable.rows) {
    const id = textCell(row, 'Id').trim()
    if (!id || id === 'Expansion') continue
    const hcIdx = numberCell(row, 'hcIdx', -1)
    if (hcIdx < 0) continue

    totalRows += 1
    const npc = numberCell(row, 'npc', 0) === 1
    const enabled = numberCell(row, 'enabled', 0) === 1
    const boss = numberCell(row, 'boss', 0) === 1
    if (npc) {
      npcRows += 1
      townNpcClassIdSet.add(hcIdx)
    }
    if (enabled) {
      enabledRows += 1
      if (!npc) {
        enabledNonNpcRows += 1
        globalEnabledNonNpcMonsterIdSet.add(hcIdx)
      }
    }

    const rec: Act1MonsterClassRecord = {
      hcIdx,
      id,
      nameStr: textCell(row, 'NameStr').trim(),
      ai: textCell(row, 'AI').trim(),
      npc,
      enabled,
      boss,
      source: 'other',
    }
    monByIdLower.set(id.toLowerCase(), rec)
    monsterByHcIdx.set(hcIdx, rec)
  }

  // 2. Parse Levels.txt for Act 1 Normal Levels 1..38 (and inspect excluded L39 Cow Level).
  const levels: Act1LevelPoolRecord[] = []
  const levelById = new Map<number, Act1LevelPoolRecord>()
  const a1MonSet = new Set<number>()
  const a1UmonSet = new Set<number>()
  let excludedCowLevelName = ''
  const excludedCowMonsterSet = new Set<number>()

  for (const row of levelsTable.rows) {
    const name = textCell(row, 'Name').trim()
    if (!name || name === 'Expansion') continue
    const id = numberCell(row, 'Id', -1)
    if (id < ACT1_NORMAL_MIN_LEVEL_ID || id > ACT1_EXCLUDED_COW_LEVEL_ID) continue

    const act = numberCell(row, 'Act', -1)
    if (act !== 0) {
      throw new Error(`Expected Act 1 level ${String(id)} (${name}) to have Act=0, got ${String(act)}`)
    }

    const monClasses = readUniqueLevelColumnMonsters(row, 'mon', monByIdLower, id)
    const umonClasses = readUniqueLevelColumnMonsters(row, 'umon', monByIdLower, id)
    const allClasses = sortNumsAsc(new Set([...monClasses, ...umonClasses]))

    if (id === ACT1_EXCLUDED_COW_LEVEL_ID) {
      excludedCowLevelName = name
      for (const hcIdx of allClasses) excludedCowMonsterSet.add(hcIdx)
      continue
    }

    const rawWp = numberCell(row, 'Waypoint', 255)
    const rec: Act1LevelPoolRecord = {
      id,
      name,
      act,
      waypoint: rawWp === 255 ? null : rawWp,
      numMon: numberCell(row, 'NumMon', 0),
      monClasses,
      umonClasses,
      allClasses,
    }
    levels.push(rec)
    levelById.set(id, rec)
    for (const hcIdx of monClasses) a1MonSet.add(hcIdx)
    for (const hcIdx of umonClasses) a1UmonSet.add(hcIdx)
  }

  levels.sort((a, b) => a.id - b.id)
  const levelIds = levels.map((lvl) => lvl.id)
  const a1LevelsUnionSet = new Set<number>([...a1MonSet, ...a1UmonSet])
  const act1LevelsTxtMonIds = sortNumsAsc(a1MonSet)
  const act1LevelsTxtUmonIds = sortNumsAsc(a1UmonSet)
  const act1LevelsTxtMonOnlyIds = sortNumsAsc(
    [...a1MonSet].filter((hcIdx) => !a1UmonSet.has(hcIdx)),
  )
  const act1LevelsTxtUmonOnlyIds = sortNumsAsc(
    [...a1UmonSet].filter((hcIdx) => !a1MonSet.has(hcIdx)),
  )
  const act1LevelsTxtMonsterIds = sortNumsAsc(a1LevelsUnionSet)

  const act1LevelsTxtMonsterClasses: Act1MonsterClassRecord[] = act1LevelsTxtMonsterIds.map(
    (hcIdx) => {
      const base = monsterByHcIdx.get(hcIdx)
      if (!base) {
        throw new Error(`Missing MonStats record for Levels.txt hcIdx=${String(hcIdx)}`)
      }
      const inMon = a1MonSet.has(hcIdx)
      const inUmon = a1UmonSet.has(hcIdx)
      const source: Act1MonsterClassRecord['source'] =
        inMon && inUmon ? 'levels-both' : inMon ? 'levels-mon' : 'levels-umon'
      return { ...base, source }
    },
  )

  // 3. Parse SuperUniques.txt and MonPreset.txt (Act 1) to derive preset & SuperUnique bosses
  //    strictly from MPQ tables (excluding L39 Cow Level's hellbovine / The Cow King).
  const superUniqueByNameLower = new Map<string, Act1SuperUniqueRecord>()
  for (const row of superUniquesTable.rows) {
    const suName = textCell(row, 'Superunique').trim()
    if (!suName || suName === 'Expansion') continue
    const superUniqueIdx = numberCell(row, 'hcIdx', -1)
    if (superUniqueIdx < 0) continue
    const className = textCell(row, 'Class').trim()
    const monRec = monByIdLower.get(className.toLowerCase())
    if (!monRec) {
      throw new Error(
        `SuperUniques.txt "${suName}" references unknown Class="${className}" not found in MonStats.txt`,
      )
    }
    superUniqueByNameLower.set(suName.toLowerCase(), {
      superUniqueIdx,
      name: suName,
      className: monRec.id,
      monHcIdx: monRec.hcIdx,
    })
  }

  const act1PresetBossIdSet = new Set<number>()
  const act1SuperUniqueSeen = new Set<number>()
  const act1SuperUniques: Act1SuperUniqueRecord[] = []

  for (const row of monPresetTable.rows) {
    const act = numberCell(row, 'Act', -1)
    if (act !== 1) continue
    const place = textCell(row, 'Place').trim()
    if (!place) continue
    const placeLower = place.toLowerCase()

    // Case A: SuperUnique entry listed in Act 1 MonPreset.txt (excluding L39 Cow Level classes).
    const su = superUniqueByNameLower.get(placeLower)
    if (su) {
      if (excludedCowMonsterSet.has(su.monHcIdx)) continue
      const monRec = monsterByHcIdx.get(su.monHcIdx)
      if (!monRec || monRec.npc) continue
      if (!act1SuperUniqueSeen.has(su.superUniqueIdx)) {
        act1SuperUniqueSeen.add(su.superUniqueIdx)
        act1SuperUniques.push(su)
      }
      if (!a1LevelsUnionSet.has(su.monHcIdx)) {
        act1PresetBossIdSet.add(su.monHcIdx)
      }
      continue
    }

    // Case B: Direct boss or `place_<boss>` entry in Act 1 MonPreset.txt (e.g. `andariel`, `place_bloodraven`).
    const candidateId = placeLower.startsWith('place_') ? placeLower.slice('place_'.length) : placeLower
    const monRec = monByIdLower.get(candidateId)
    if (
      monRec &&
      !monRec.npc &&
      monRec.boss &&
      !excludedCowMonsterSet.has(monRec.hcIdx) &&
      !a1LevelsUnionSet.has(monRec.hcIdx)
    ) {
      act1PresetBossIdSet.add(monRec.hcIdx)
    }
  }

  act1SuperUniques.sort((a, b) => a.superUniqueIdx - b.superUniqueIdx)
  const act1PresetBossIds = sortNumsAsc(act1PresetBossIdSet)
  const act1PresetBossClasses: Act1MonsterClassRecord[] = act1PresetBossIds.map((hcIdx) => {
    const base = monsterByHcIdx.get(hcIdx)
    if (!base) {
      throw new Error(`Missing MonStats record for Act 1 preset boss hcIdx=${String(hcIdx)}`)
    }
    return { ...base, source: 'preset-boss' }
  })

  const act1AllHostileMonsterIds = sortNumsAsc(
    new Set([...act1LevelsTxtMonsterIds, ...act1PresetBossIds]),
  )
  const act1AllHostileMonsterClasses: Act1MonsterClassRecord[] = [
    ...act1LevelsTxtMonsterClasses,
    ...act1PresetBossClasses,
  ].sort((a, b) => a.hcIdx - b.hcIdx)

  // 4. Parse Skills.txt denominators.
  const skillById = new Map<number, Act1SkillRecord>()
  const validSkillIdSet = new Set<number>()
  let totalSkills = 0
  let allPlayerSkills = 0
  let classicPlayerSkills = 0

  for (const row of skillsTable.rows) {
    const skillName = textCell(row, 'skill').trim()
    if (!skillName || skillName === 'Expansion') continue
    const id = numberCell(row, 'Id', -1)
    if (id < 0) continue

    totalSkills += 1
    const charClass = textCell(row, 'charclass').trim().toLowerCase()
    if (ALL_PLAYER_CHAR_CLASSES.has(charClass)) {
      allPlayerSkills += 1
    }
    if (CLASSIC_CHAR_CLASSES.has(charClass)) {
      classicPlayerSkills += 1
    }
    skillById.set(id, { id, name: skillName, charClass })
    validSkillIdSet.add(id)
  }

  return {
    mpqDir,
    levels,
    levelById,
    levelIds,
    excludedCowLevelId: ACT1_EXCLUDED_COW_LEVEL_ID,
    excludedCowLevelName,
    excludedCowMonsterClassIds: sortNumsAsc(excludedCowMonsterSet),
    act1LevelsTxtMonIds,
    act1LevelsTxtUmonIds,
    act1LevelsTxtMonOnlyIds,
    act1LevelsTxtUmonOnlyIds,
    act1LevelsTxtMonsterClasses,
    act1LevelsTxtMonsterIds,
    act1PresetBossClasses,
    act1PresetBossIds,
    act1AllHostileMonsterClasses,
    act1AllHostileMonsterIds,
    act1SuperUniques,
    townNpcClassIds: sortNumsAsc(townNpcClassIdSet),
    townNpcClassIdSet,
    monsterByHcIdx,
    globalMonStatsSummary: {
      totalRows,
      enabledRows,
      enabledNonNpcRows,
      npcRows,
    },
    globalEnabledNonNpcMonsterIdSet,
    skillsSummary: {
      totalRows: totalSkills,
      allPlayerSkills,
      classicPlayerSkills,
    },
    skillById,
    validSkillIdSet,
    act1QuestWordMap: ACT1_QUEST_WORD_MAP,
  }
}

export function getAct1MonsterPoolForLevel(
  data: Act1ExtractedCatalogData,
  levelId: number,
): readonly number[] {
  const rec = data.levelById.get(levelId)
  if (!rec) {
    throw new Error(
      `Level ${String(levelId)} is outside Act 1 Normal pilot scope (${String(ACT1_NORMAL_MIN_LEVEL_ID)}..${String(ACT1_NORMAL_MAX_LEVEL_ID)})`,
    )
  }
  return rec.allClasses
}

export function formatAct1CatalogDataSummary(data: Act1ExtractedCatalogData): string {
  const lines: string[] = []
  lines.push('=== Act 1 Normal Pilot Denominators (1.13c MPQ Ground Truth) ===')
  lines.push(
    `Levels: ${String(data.levels.length)} (IDs ${String(data.levelIds[0])}..${String(data.levelIds[data.levelIds.length - 1])}; excluded L${String(data.excludedCowLevelId)} "${data.excludedCowLevelName}")`,
  )
  lines.push(
    `Act 1 Levels.txt Monsters (mon1..10 U umon1..10, npc!=1): ${String(data.act1LevelsTxtMonsterIds.length)} (mon=${String(data.act1LevelsTxtMonIds.length)}, umon=${String(data.act1LevelsTxtUmonIds.length)}, mon-only=[${data.act1LevelsTxtMonOnlyIds.join(',')}], umon-only=[${data.act1LevelsTxtUmonOnlyIds.join(',')}])`,
  )
  lines.push(
    `Act 1 Preset/SuperUnique Bosses: ${String(data.act1PresetBossIds.length)} (${data.act1PresetBossClasses.map((m) => `${String(m.hcIdx)}:${m.id}`).join(', ')})`,
  )
  lines.push(
    `Act 1 Combined Hostile Classes: ${String(data.act1AllHostileMonsterIds.length)} (${String(data.act1LevelsTxtMonsterIds.length)} + ${String(data.act1PresetBossIds.length)})`,
  )
  lines.push(
    `Global MonStats.txt: ${String(data.globalMonStatsSummary.enabledNonNpcRows)} enabled non-NPC (${String(data.globalMonStatsSummary.enabledRows)} enabled - ${String(data.globalMonStatsSummary.npcRows)} NPCs, out of ${String(data.globalMonStatsSummary.totalRows)} total rows)`,
  )
  lines.push(
    `Skills.txt: ${String(data.skillsSummary.classicPlayerSkills)} classic 5-class / ${String(data.skillsSummary.allPlayerSkills)} LoD 7-class player skills (${String(data.skillsSummary.totalRows)} total rows)`,
  )
  lines.push('')
  lines.push('--- Per-Level Act 1 Normal Monster Pools ---')
  for (const lvl of data.levels) {
    const mons = lvl.allClasses
      .map((hcIdx) => {
        const rec = data.monsterByHcIdx.get(hcIdx)
        return `${String(hcIdx)}:${rec ? rec.id : 'unknown'}`
      })
      .join(', ')
    const wpStr = lvl.waypoint === null ? '-' : String(lvl.waypoint)
    lines.push(
      `L${String(lvl.id).padStart(2, ' ')} WP=${wpStr} numMon=${String(lvl.numMon)} ${lvl.name.padEnd(28, ' ')} [${mons}]`,
    )
  }
  return lines.join('\n')
}

function serializeExtractedDataForJson(data: Act1ExtractedCatalogData): Record<string, unknown> {
  return {
    levelsCount: data.levels.length,
    levelIds: data.levelIds,
    excludedCowLevelId: data.excludedCowLevelId,
    excludedCowLevelName: data.excludedCowLevelName,
    excludedCowMonsterClassIds: data.excludedCowMonsterClassIds,
    act1LevelsTxtMonsterCount: data.act1LevelsTxtMonsterIds.length,
    act1LevelsTxtMonIds: data.act1LevelsTxtMonIds,
    act1LevelsTxtUmonIds: data.act1LevelsTxtUmonIds,
    act1LevelsTxtMonOnlyIds: data.act1LevelsTxtMonOnlyIds,
    act1LevelsTxtUmonOnlyIds: data.act1LevelsTxtUmonOnlyIds,
    act1LevelsTxtMonsterClasses: data.act1LevelsTxtMonsterClasses,
    act1PresetBossCount: data.act1PresetBossIds.length,
    act1PresetBossClasses: data.act1PresetBossClasses,
    act1AllHostileMonsterCount: data.act1AllHostileMonsterIds.length,
    act1AllHostileMonsterIds: data.act1AllHostileMonsterIds,
    act1SuperUniques: data.act1SuperUniques,
    townNpcClassCount: data.townNpcClassIds.length,
    townNpcClassIds: data.townNpcClassIds,
    globalMonStatsSummary: data.globalMonStatsSummary,
    skillsSummary: data.skillsSummary,
    act1QuestWordMap: data.act1QuestWordMap,
    levels: data.levels,
  }
}

function main(): void {
  const args = process.argv.slice(2)
  let asJson = false
  let mpqDir = DEFAULT_NODE_MPQ_DIR
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--json') {
      asJson = true
    } else if (arg === '--mpq-dir') {
      const next = args[i + 1]
      if (!next) {
        throw new Error('--mpq-dir requires a directory path')
      }
      mpqDir = next
      i += 1
    } else {
      throw new Error(`Unknown CLI flag: ${String(arg)}`)
    }
  }
  const data = extractAct1CatalogData(mpqDir)
  if (asJson) {
    console.log(JSON.stringify(serializeExtractedDataForJson(data), null, 2))
  } else {
    console.log(formatAct1CatalogDataSummary(data))
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  main()
}
