#!/usr/bin/env npx tsx
/**
 * `#2105` (`[K9-11]`): Deterministic multi-seed set-cover solver for the Act 5 Nightmare & Hell
 * guest monster catalog (`tools/oracle/act5-nm-hell-guest-catalog.json`).
 *
 * Uses the exact ported 1.13c `MONREG_InitGameMonsterRegionsFromGameSeed_6FCEACC0_113c`
 * (`D2Game:0x6FCEACC0 -> 0x6FCEAB30 -> 0x6FCEA760`) against hydrated `Levels.bin` + `MonStats.bin`
 * so every `(levelId, seed)` roll matches real 1.13c `D2Game.dll` 100% bit-identically.
 *
 * Solves a minimal deterministic set-cover across the 20 active Act 5 NM/Hell levels
 * (`L110..L119, L122..L131`) covering:
 * - 100% of all 143 spawnable Act 5 `Levels.txt` `nmon1..10` classes (incl. `[575, 580, 605]`,
 *   using Blizzard `levels.bin` first-match resolution `617:cr_lancer8` in `L128`), AND
 * - 100% of all 7 guest-monster minions (`[642, 643, 644, 671, 672, 699, 700]`) = 150 classes,
 * - mixing BOTH Nightmare (`difficulty: 1`, `k9-nm-a5-guests.d2s`) and Hell (`difficulty: 2`,
 *   `k9-hell-a5-guests.d2s`).
 *
 * Usage:
 *   npx tsx tools/oracle/find-act5-guest-seeds.ts [--write] [--out <path>] [--seeds <count>]
 */

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  D2COMMON_SGPT_DATATABLES_VA_113C,
  D2GameStrc_SIZE,
  SEED_InitLowSeed113c,
  SEED_InitSeed113c,
} from '../../src/server/index.ts'
import { MONREG_InitGameMonsterRegionsFromGameSeed_6FCEACC0_113c } from '../../src/server/game/k2-w7b4-113c.ts'
import {
  D2GAME_IAT_GDW_BITMASKS_VA_113C,
  initD2GameGlobalsInMem113c,
} from '../../src/server/game/regpop-spawn-113c.ts'
import {
  ensureD2CommonPathGlobals113c,
  ensureObjectsTxtTable113c,
} from '../../src/server/game/tables-bootstrap-113c.ts'
import { SparseMemory113c } from '../../src/server/mem/sparse-memory.ts'
import { hydrateDrlgDataTablesIntoMemory113c } from '../../src/server/tables/drlg-datatbls-113c.ts'
import {
  ACT5_GUEST_GROUP_ID,
  DEFAULT_ACT5_GUEST_CATALOG_PATH,
  validateAct5GuestCatalog,
  type Act5GuestCatalogCell,
  type Act5GuestCatalogDocument,
} from './act5-guest-catalog-schema.ts'
import {
  EXCLUDED_HELL_ONLY_LEVEL_IDS,
  extractAct5GuestMonsterPool,
  type Act5GuestMonsterPoolData,
} from './extract-act-catalog-data.ts'

const NM_GUEST_SAVE = 'tests/fixtures/oracle/saves/k9/k9-nm-a5-guests.d2s'
const HELL_GUEST_SAVE = 'tests/fixtures/oracle/saves/k9/k9-hell-a5-guests.d2s'

const DEFAULT_START_SEED = 10001
const DEFAULT_SEED_COUNT = 2000

/** Direct Act 5 waypoint levels (0-hop travel from WP). */
const DIRECT_WP_LEVEL_SET: ReadonlySet<number> = new Set([
  111, 112, 113, 115, 117, 118, 123, 129,
])

/** Nearest Act 5 waypoint areaId for each active Act 5 NM/Hell level. */
export const ACT5_GUEST_LEVEL_START_WP: Readonly<Record<number, number>> = {
  110: 111, // Frigid Highlands WP -> short south walk to Bloody Foothills
  111: 111,
  112: 112,
  113: 113,
  114: 113, // Crystalline Passage WP -> Frozen River warp
  115: 115,
  116: 115, // Glacial Trail WP -> Drifter Cavern warp
  117: 117,
  118: 118,
  119: 118, // Ancients' Way WP -> Icy Cellar warp
  122: 123, // Halls of Pain WP -> Halls of Anguish up-warp
  123: 123,
  124: 123, // Halls of Pain WP -> Halls of Vaught down-warp
  125: 111, // Frigid Highlands WP -> Abaddon Red Portal
  126: 112, // Arreat Plateau WP -> Pit of Acheron Red Portal
  127: 117, // Frozen Tundra WP -> Infernal Pit Red Portal
  128: 129, // Worldstone Keep L2 WP -> WSK L1 up-warp
  129: 129,
  130: 129, // Worldstone Keep L2 WP -> WSK L3 down-warp
  131: 129, // Worldstone Keep L2 WP -> WSK L3 -> Throne of Destruction
} as const

/** Short slug per active Act 5 NM/Hell level for deterministic kebab-case cell IDs. */
const LEVEL_SLUG_BY_ID: Readonly<Record<number, string>> = {
  110: 'foothills',
  111: 'frigid',
  112: 'arreat',
  113: 'crystalline',
  114: 'frozen-river',
  115: 'glacial',
  116: 'drifter',
  117: 'tundra',
  118: 'ancients-way',
  119: 'icy-cellar',
  122: 'anguish',
  123: 'pain',
  124: 'vaught',
  125: 'abaddon',
  126: 'acheron',
  127: 'infernal-pit',
  128: 'wsk1',
  129: 'wsk2',
  130: 'wsk3',
  131: 'throne',
} as const

/** Adjacent 1-hop level pairs reachable cleanly from a single Act 5 waypoint on the same seed. */
const ADJACENT_LEVEL_PAIRS: readonly (readonly [number, number])[] = [
  [111, 110],
  [111, 125],
  [112, 126],
  [113, 114],
  [115, 116],
  [117, 127],
  [118, 119],
  [123, 122],
  [123, 124],
  [129, 128],
  [129, 130],
  [130, 131],
] as const

interface MonRegSimulator {
  rollAct5Levels(seed: number, difficulty: 1 | 2): Map<number, readonly number[]>
}

export function createAct5MonRegSimulator(pool: Act5GuestMonsterPoolData): MonRegSimulator {
  const makeMem = (): SparseMemory113c => {
    const m = new SparseMemory113c()
    ensureD2CommonPathGlobals113c(m)
    ensureObjectsTxtTable113c(m)
    hydrateDrlgDataTablesIntoMemory113c(m)
    const sgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    initD2GameGlobalsInMem113c(m, sgpt)
    const pMasks = m.alloc(128) >>> 0
    for (let i = 0; i < 32; i++) {
      m.setU32((pMasks + i * 4) >>> 0, (1 << i) >>> 0)
    }
    m.setU32(D2GAME_IAT_GDW_BITMASKS_VA_113C, pMasks)
    return m
  }

  let mem = makeMem()
  let calls = 0

  return {
    rollAct5Levels(seed: number, difficulty: 1 | 2): Map<number, readonly number[]> {
      // Refresh sparse heap periodically so scanning thousands of seeds stays bounded in RAM.
      if (calls >= 250) {
        mem = makeMem()
        calls = 0
      }
      calls += 1
      const pGame = mem.alloc(D2GameStrc_SIZE) >>> 0
      mem.setU8((pGame + 0x6d) >>> 0, difficulty)
      mem.setU32((pGame + 0x70) >>> 0, 1) // bExpansion = 1
      SEED_InitSeed113c(mem, (pGame + 0xd0) >>> 0)
      SEED_InitLowSeed113c(mem, (pGame + 0xd0) >>> 0, seed >>> 0)
      MONREG_InitGameMonsterRegionsFromGameSeed_6FCEACC0_113c(mem, pGame)

      const out = new Map<number, readonly number[]>()
      for (const lvlId of pool.activeLevelIds) {
        const pRegion = mem.u32((pGame + 0xf0 + lvlId * 4) >>> 0) >>> 0
        const count = mem.u8((pRegion + 0x10) >>> 0)
        const ids: number[] = []
        for (let i = 0; i < count; i++) {
          ids.push(mem.u16((pRegion + 0x14 + i * 0x34) >>> 0))
        }
        out.set(lvlId, ids)
      }
      return out
    },
  }
}

interface CandidateCell {
  readonly targetLevels: readonly number[]
  readonly seed: number
  readonly covers: readonly number[]
  readonly cost: number
}

function singleLevelCost(lvlId: number): number {
  if (DIRECT_WP_LEVEL_SET.has(lvlId)) return 1.0
  if (lvlId === 131) return 1.55
  return 1.2
}

function pairLevelCost(a: number, b: number): number {
  if (b === 131) return 1.85
  if (b === 125 || b === 126 || b === 127) return 1.6
  return 1.5
}

export interface SolveAct5GuestCatalogOptions {
  readonly startSeed?: number
  readonly seedCount?: number
  readonly pool?: Act5GuestMonsterPoolData
}

/**
 * Deterministically solves a minimal set-cover of `(targetLevels, seed, difficulty)` cells
 * covering 100% of all 20 active Act 5 NM/Hell levels and all 150 required Act 5 guest monster
 * classes (`143` spawnable `nmon` incl. `[575, 580, 605]` + `7` guest minions).
 */
export function solveAct5GuestCatalog(
  options?: SolveAct5GuestCatalogOptions,
): Act5GuestCatalogDocument {
  const pool = options?.pool ?? extractAct5GuestMonsterPool()
  const startSeed = options?.startSeed ?? DEFAULT_START_SEED
  const seedCount = options?.seedCount ?? DEFAULT_SEED_COUNT
  const sim = createAct5MonRegSimulator(pool)

  const candidates: CandidateCell[] = []
  const seenSig = new Set<string>()

  const expandRolledWithMinions = (rolledIds: readonly number[]): number[] => {
    const s = new Set<number>()
    for (const id of rolledIds) {
      if (pool.allRequiredGuestMonsterIdSet.has(id)) s.add(id)
      const mins = pool.guestMinionIdsByParent.get(id)
      if (mins) {
        for (const mid of mins) s.add(mid)
      }
    }
    return [...s].sort((a, b) => a - b)
  }

  for (let offset = 0; offset < seedCount; offset++) {
    const seed = startSeed + offset
    const rolledByLvl = sim.rollAct5Levels(seed, 1)

    for (const lvlId of pool.activeLevelIds) {
      const covers = expandRolledWithMinions(rolledByLvl.get(lvlId) ?? [])
      const sig = `${String(lvlId)}:${covers.join(',')}`
      if (!seenSig.has(sig)) {
        seenSig.add(sig)
        candidates.push({
          targetLevels: [lvlId],
          seed,
          covers,
          cost: singleLevelCost(lvlId),
        })
      }
    }

    for (const [a, b] of ADJACENT_LEVEL_PAIRS) {
      const merged = [
        ...(rolledByLvl.get(a) ?? []),
        ...(rolledByLvl.get(b) ?? []),
      ]
      const covers = expandRolledWithMinions(merged)
      const sig = `${String(a)}+${String(b)}:${covers.join(',')}`
      if (!seenSig.has(sig)) {
        seenSig.add(sig)
        candidates.push({
          targetLevels: [a, b],
          seed,
          covers,
          cost: pairLevelCost(a, b),
        })
      }
    }
  }

  const uncoveredMons = new Set<number>(pool.allRequiredGuestMonsterIds)
  const uncoveredLvls = new Set<number>(pool.activeLevelIds)
  const picked: CandidateCell[] = []

  while (uncoveredMons.size > 0 || uncoveredLvls.size > 0) {
    let best: CandidateCell | null = null
    let bestScore = -1
    let bestNewCount = -1

    for (const cand of candidates) {
      let newlyMons = 0
      for (const id of cand.covers) {
        if (uncoveredMons.has(id)) newlyMons += 1
      }
      let newlyLvls = 0
      for (const lvl of cand.targetLevels) {
        if (uncoveredLvls.has(lvl)) newlyLvls += 1
      }
      if (newlyMons === 0 && newlyLvls === 0) continue

      const score = (newlyMons + newlyLvls * 0.45) / cand.cost
      const better =
        score > bestScore ||
        (score === bestScore && newlyMons > bestNewCount) ||
        (score === bestScore &&
          newlyMons === bestNewCount &&
          best !== null &&
          (cand.targetLevels[0]! < best.targetLevels[0]! ||
            (cand.targetLevels[0]! === best.targetLevels[0]! && cand.seed < best.seed)))
      if (better) {
        best = cand
        bestScore = score
        bestNewCount = newlyMons
      }
    }

    if (best === null) {
      throw new Error(
        `Unable to cover remaining Act 5 guest monsters [${[...uncoveredMons].sort((a, b) => a - b).join(',')}] / levels [${[...uncoveredLvls].sort((a, b) => a - b).join(',')}] within ${String(seedCount)} seeds`,
      )
    }
    picked.push(best)
    for (const id of best.covers) uncoveredMons.delete(id)
    for (const lvl of best.targetLevels) uncoveredLvls.delete(lvl)
  }

  // Sort deterministically by (primary level, secondary level, seed) for stable readable catalog IDs.
  picked.sort((a, b) => {
    const l0 = a.targetLevels[0]! - b.targetLevels[0]!
    if (l0 !== 0) return l0
    const l1 = (a.targetLevels[1] ?? 0) - (b.targetLevels[1] ?? 0)
    if (l1 !== 0) return l1
    return a.seed - b.seed
  })

  // Assign Nightmare (1) and Hell (2) evenly across cells (~50/50 split) so every zone family
  // exercises both Nightmare and Hell Act 5 guest populations.
  const slugCounts = new Map<string, number>()
  const cells: Act5GuestCatalogCell[] = picked.map((entry, idx) => {
    const difficulty: 1 | 2 = idx % 2 === 0 ? 1 : 2
    const diffTag = difficulty === 1 ? 'nm' : 'hell'
    const lvlSlug = entry.targetLevels
      .map((lvl) => LEVEL_SLUG_BY_ID[lvl] ?? `l${String(lvl)}`)
      .join('-')
    const baseKey = `${diffTag}-${lvlSlug}`
    const seq = (slugCounts.get(baseKey) ?? 0) + 1
    slugCounts.set(baseKey, seq)
    const cellId = `k9-a5nmh-${baseKey}-s${String(seq)}`

    const primaryLvl = entry.targetLevels[0]!
    const startWp = ACT5_GUEST_LEVEL_START_WP[primaryLvl] ?? 109
    const isMulti = entry.targetLevels.length > 1
    const hasThrone = entry.targetLevels.includes(131)
    const maxFrames = hasThrone ? 2800 : isMulti ? 2200 : 1600

    const monNames = entry.covers
      .map((id) => `${String(id)}:${pool.monsterByHcIdx.get(id)?.id ?? '?'}`)
      .join(', ')
    const lvlList = entry.targetLevels.map((l) => `L${String(l)}`).join('+')
    const diffLabel = difficulty === 1 ? 'Nightmare' : 'Hell'

    return {
      cellId,
      group: ACT5_GUEST_GROUP_ID,
      title: `Act 5 ${diffLabel} ${lvlList} guest sweep seed ${String(entry.seed)} (${monNames})`,
      prereqSave: difficulty === 1 ? NM_GUEST_SAVE : HELL_GUEST_SAVE,
      seed: entry.seed,
      difficulty,
      maxFrames,
      goal: 'sweep-act5-guests',
      targetLevels: [...entry.targetLevels],
      expectedMonsters: [...entry.covers],
      expectedSkills: [40, 42, 47, 54, 64],
      params: {
        startWaypointAreaId: startWp,
        clearRoomsPerLevel: isMulti ? 8 : 10,
        primarySkillId: 64,
        secondarySkillId: 47,
        minCombatFrames: 25,
      },
    }
  })

  const doc: Act5GuestCatalogDocument = {
    schemaVersion: 1,
    act: 5,
    difficulties: [1, 2],
    group: ACT5_GUEST_GROUP_ID,
    excludedLevels: [...EXCLUDED_HELL_ONLY_LEVEL_IDS],
    cells,
  }

  return validateAct5GuestCatalog(doc, pool, { requireComplete: true })
}

function main(): void {
  const args = process.argv.slice(2)
  let write = false
  let outPath = DEFAULT_ACT5_GUEST_CATALOG_PATH
  let seedCount = DEFAULT_SEED_COUNT
  let startSeed = DEFAULT_START_SEED

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--write') {
      write = true
    } else if (arg === '--out' && args[i + 1] !== undefined) {
      outPath = resolve(args[++i]!)
    } else if (arg === '--seeds' && args[i + 1] !== undefined) {
      seedCount = Number.parseInt(args[++i]!, 10)
    } else if (arg === '--start-seed' && args[i + 1] !== undefined) {
      startSeed = Number.parseInt(args[++i]!, 10)
    } else {
      throw new Error(`Unknown CLI flag: ${arg}`)
    }
  }

  const pool = extractAct5GuestMonsterPool()
  const doc = solveAct5GuestCatalog({ pool, startSeed, seedCount })
  const nmCount = doc.cells.filter((c) => c.difficulty === 1).length
  const hellCount = doc.cells.filter((c) => c.difficulty === 2).length
  const coveredMons = new Set(doc.cells.flatMap((c) => c.expectedMonsters))
  const coveredLvls = new Set(doc.cells.flatMap((c) => c.targetLevels))

  console.log(
    `[find-act5-guest-seeds] Solved ${String(doc.cells.length)} cells (NM=${String(nmCount)}, Hell=${String(hellCount)}) covering ${String(coveredLvls.size)}/${String(pool.activeLevelIds.length)} levels & ${String(coveredMons.size)}/${String(pool.allRequiredGuestMonsterIds.length)} required guest monsters (143 spawnable nmon incl. [575,580,605] + 7 guest minions)`,
  )
  for (const c of doc.cells) {
    console.log(
      `  ${c.cellId} [d=${String(c.difficulty)} seed=${String(c.seed)} wp=${String(c.params?.startWaypointAreaId)} lvls=${c.targetLevels.join(',')}]: ${String(c.expectedMonsters.length)} mons [${c.expectedMonsters.join(',')}]`,
    )
  }

  if (write) {
    writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
    console.log(`[find-act5-guest-seeds] Wrote ${outPath}`)
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  main()
}
