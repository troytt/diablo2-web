/**
 * `#2105` (`[K9-11]`): Dedicated multi-difficulty Act 5 Nightmare & Hell guest monster catalog
 * schema and strict validator (`act5-nm-hell-guest-catalog.json`).
 *
 * Intentionally kept strictly separate from Normal-only `tools/oracle/act-catalog-schema.ts` so
 * `ALL_CATALOG_GROUP_IDS` (23 Normal groups), `GROUP_LEVEL_PARTITION` (132 Normal levels), and
 * Normal `validateActCatalog` (`difficulty === 0`, forbidding `[575, 580, 605]` in Normal Act 5)
 * remain 100% untouched.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ACT5_NON_SPAWNABLE_NMON_IDS,
  EXCLUDED_HELL_ONLY_LEVEL_IDS,
  extractAct5GuestMonsterPool,
  type Act5GuestMonsterPoolData,
} from './extract-act-catalog-data.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

export const DEFAULT_ACT5_GUEST_CATALOG_PATH = resolve(HERE, 'act5-nm-hell-guest-catalog.json')

export const ACT5_GUEST_GROUP_ID = 'K9-A5NMH' as const
export type Act5GuestGroupId = typeof ACT5_GUEST_GROUP_ID

export const ACT5_GUEST_GOAL_KINDS = ['sweep-act5-guests'] as const
export type Act5GuestGoalKind = (typeof ACT5_GUEST_GOAL_KINDS)[number]

export const ACT5_WAYPOINT_AREA_IDS_113C: readonly number[] = [
  109, 111, 112, 113, 115, 123, 117, 118, 129,
] as const

export interface Act5GuestGoalParams {
  readonly startWaypointAreaId?: number
  readonly clearRoomsPerLevel?: number
  readonly primarySkillId?: number
  readonly secondarySkillId?: number
  readonly minCombatFrames?: number
}

export interface Act5GuestCatalogCell {
  readonly cellId: string
  readonly group: Act5GuestGroupId
  readonly title: string
  readonly prereqSave: string
  readonly seed: number
  readonly difficulty: 1 | 2
  readonly playersX?: number
  readonly maxFrames: number
  readonly goal: Act5GuestGoalKind
  readonly targetLevels: readonly number[]
  readonly expectedMonsters: readonly number[]
  readonly expectedSkills: readonly number[]
  readonly params?: Act5GuestGoalParams
}

export interface Act5GuestCatalogDocument {
  readonly schemaVersion: 1
  readonly act: 5
  readonly difficulties: readonly [1, 2]
  readonly group: Act5GuestGroupId
  readonly excludedLevels: readonly number[]
  readonly cells: readonly Act5GuestCatalogCell[]
}

export interface ValidateAct5GuestCatalogOptions {
  /**
   * When `true`, additionally verifies:
   * - BOTH `difficulty: 1` (Nightmare) AND `difficulty: 2` (Hell) cells are present;
   * - all 20 active Act 5 NM/Hell levels (`L110..L119, L122..L131`) are covered;
   * - 100% of all `143` spawnable Act 5 `nmon1..10` classes (incl. `L110` `[575, 580, 605]`) AND
   *   all `7` guest-monster minions (`[642, 643, 644, 671, 672, 699, 700]`) — `150` total — are
   *   covered across `cells[].expectedMonsters`.
   */
  readonly requireComplete?: boolean
}

export class Act5GuestCatalogValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Act5GuestCatalogValidationError'
  }
}

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const K9_SAVE_PATH_RE = /^tests\/fixtures\/oracle\/saves\/k9\/[a-z0-9][a-z0-9-]*\.d2s$/
const ACT5_WP_SET = new Set<number>(ACT5_WAYPOINT_AREA_IDS_113C)
const HELL_ONLY_SET = new Set<number>(EXCLUDED_HELL_ONLY_LEVEL_IDS)
const NON_SPAWNABLE_NMON_SET = new Set<number>(ACT5_NON_SPAWNABLE_NMON_IDS)
const GOAL_SET = new Set<string>(ACT5_GUEST_GOAL_KINDS)

const ROOT_ALLOWED_KEYS = new Set<string>([
  'schemaVersion',
  'act',
  'difficulties',
  'group',
  'excludedLevels',
  'cells',
])

const CELL_ALLOWED_KEYS = new Set<string>([
  'cellId',
  'group',
  'title',
  'prereqSave',
  'seed',
  'difficulty',
  'playersX',
  'maxFrames',
  'goal',
  'targetLevels',
  'expectedMonsters',
  'expectedSkills',
  'params',
])

const PARAMS_ALLOWED_KEYS = new Set<string>([
  'startWaypointAreaId',
  'clearRoomsPerLevel',
  'primarySkillId',
  'secondarySkillId',
  'minCombatFrames',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Act5GuestCatalogValidationError(`${context}: unknown key "${key}"`)
    }
  }
}

function assertNonEmptyString(value: unknown, context: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Act5GuestCatalogValidationError(`${context}: must be a non-empty string`)
  }
  return value
}

function assertIntInRange(value: unknown, min: number, max: number, context: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Act5GuestCatalogValidationError(
      `${context}: must be an integer in [${String(min)}, ${String(max)}], got ${String(value)}`,
    )
  }
  return value
}

function validateParams(
  rawParams: unknown,
  validSkillIds: ReadonlySet<number>,
  context: string,
): Act5GuestGoalParams | undefined {
  if (rawParams === undefined) return undefined
  if (!isPlainRecord(rawParams)) {
    throw new Act5GuestCatalogValidationError(`${context}.params: must be an object when provided`)
  }
  assertAllowedKeys(rawParams, PARAMS_ALLOWED_KEYS, `${context}.params`)

  const out: Record<string, number> = {}
  if (rawParams.startWaypointAreaId !== undefined) {
    const wp = assertIntInRange(
      rawParams.startWaypointAreaId,
      109,
      132,
      `${context}.params.startWaypointAreaId`,
    )
    if (!ACT5_WP_SET.has(wp)) {
      throw new Act5GuestCatalogValidationError(
        `${context}.params.startWaypointAreaId: ${String(wp)} is not a valid Act 5 waypoint (allowed: ${ACT5_WAYPOINT_AREA_IDS_113C.join(', ')})`,
      )
    }
    out.startWaypointAreaId = wp
  }
  if (rawParams.clearRoomsPerLevel !== undefined) {
    out.clearRoomsPerLevel = assertIntInRange(
      rawParams.clearRoomsPerLevel,
      1,
      40,
      `${context}.params.clearRoomsPerLevel`,
    )
  }
  if (rawParams.primarySkillId !== undefined) {
    const sk = assertIntInRange(rawParams.primarySkillId, 0, 1000, `${context}.params.primarySkillId`)
    if (!validSkillIds.has(sk)) {
      throw new Act5GuestCatalogValidationError(
        `${context}.params.primarySkillId: unknown skill ID ${String(sk)}`,
      )
    }
    out.primarySkillId = sk
  }
  if (rawParams.secondarySkillId !== undefined) {
    const sk = assertIntInRange(
      rawParams.secondarySkillId,
      0,
      1000,
      `${context}.params.secondarySkillId`,
    )
    if (!validSkillIds.has(sk)) {
      throw new Act5GuestCatalogValidationError(
        `${context}.params.secondarySkillId: unknown skill ID ${String(sk)}`,
      )
    }
    out.secondarySkillId = sk
  }
  if (rawParams.minCombatFrames !== undefined) {
    out.minCombatFrames = assertIntInRange(
      rawParams.minCombatFrames,
      0,
      1000,
      `${context}.params.minCombatFrames`,
    )
  }
  return out as Act5GuestGoalParams
}

/**
 * Strictly validates an Act 5 Nightmare & Hell guest monster catalog document against live 1.13c
 * MPQ data (`extractAct5GuestMonsterPool()`).
 */
export function validateAct5GuestCatalog(
  raw: unknown,
  poolData?: Act5GuestMonsterPoolData,
  options?: ValidateAct5GuestCatalogOptions,
): Act5GuestCatalogDocument {
  if (!isPlainRecord(raw)) {
    throw new Act5GuestCatalogValidationError('Act 5 guest catalog root must be a JSON object')
  }
  assertAllowedKeys(raw, ROOT_ALLOWED_KEYS, 'root')

  const pool = poolData ?? extractAct5GuestMonsterPool()

  if (raw.schemaVersion !== 1) {
    throw new Act5GuestCatalogValidationError(
      `root.schemaVersion: expected 1, got ${String(raw.schemaVersion)}`,
    )
  }
  if (raw.act !== 5) {
    throw new Act5GuestCatalogValidationError(`root.act: expected 5, got ${String(raw.act)}`)
  }
  if (
    !Array.isArray(raw.difficulties) ||
    raw.difficulties.length !== 2 ||
    raw.difficulties[0] !== 1 ||
    raw.difficulties[1] !== 2
  ) {
    throw new Act5GuestCatalogValidationError(
      `root.difficulties: must be [1, 2], got ${JSON.stringify(raw.difficulties)}`,
    )
  }
  if (raw.group !== ACT5_GUEST_GROUP_ID) {
    throw new Act5GuestCatalogValidationError(
      `root.group: expected "${ACT5_GUEST_GROUP_ID}", got ${JSON.stringify(raw.group)}`,
    )
  }
  const rawExcluded = raw.excludedLevels
  if (
    !Array.isArray(rawExcluded) ||
    rawExcluded.length !== EXCLUDED_HELL_ONLY_LEVEL_IDS.length ||
    EXCLUDED_HELL_ONLY_LEVEL_IDS.some((lvl, idx) => rawExcluded[idx] !== lvl)
  ) {
    throw new Act5GuestCatalogValidationError(
      `root.excludedLevels: must be [${EXCLUDED_HELL_ONLY_LEVEL_IDS.join(', ')}]`,
    )
  }
  if (!Array.isArray(raw.cells) || raw.cells.length === 0) {
    throw new Act5GuestCatalogValidationError('root.cells: must be a non-empty array')
  }

  const seenCellIds = new Set<string>()
  const coveredDifficulties = new Set<1 | 2>()
  const coveredLevels = new Set<number>()
  const coveredMonsters = new Set<number>()
  const cells: Act5GuestCatalogCell[] = []

  for (let i = 0; i < raw.cells.length; i++) {
    const rawCell = raw.cells[i]
    const ctx = `cells[${String(i)}]`
    if (!isPlainRecord(rawCell)) {
      throw new Act5GuestCatalogValidationError(`${ctx}: must be an object`)
    }
    assertAllowedKeys(rawCell, CELL_ALLOWED_KEYS, ctx)

    const cellId = assertNonEmptyString(rawCell.cellId, `${ctx}.cellId`)
    if (!KEBAB_ID_RE.test(cellId)) {
      throw new Act5GuestCatalogValidationError(`${ctx}.cellId: "${cellId}" must be kebab-case`)
    }
    if (!cellId.startsWith('k9-a5nmh-')) {
      throw new Act5GuestCatalogValidationError(
        `${ctx}.cellId: "${cellId}" must start with "k9-a5nmh-"`,
      )
    }
    if (seenCellIds.has(cellId)) {
      throw new Act5GuestCatalogValidationError(`${ctx}.cellId: duplicate cellId "${cellId}"`)
    }
    seenCellIds.add(cellId)

    const cellCtx = `${ctx}("${cellId}")`
    if (rawCell.group !== ACT5_GUEST_GROUP_ID) {
      throw new Act5GuestCatalogValidationError(
        `${cellCtx}.group: expected "${ACT5_GUEST_GROUP_ID}", got ${JSON.stringify(rawCell.group)}`,
      )
    }

    const title = assertNonEmptyString(rawCell.title, `${cellCtx}.title`)
    const prereqSave = assertNonEmptyString(rawCell.prereqSave, `${cellCtx}.prereqSave`)
    if (!K9_SAVE_PATH_RE.test(prereqSave)) {
      throw new Act5GuestCatalogValidationError(
        `${cellCtx}.prereqSave: invalid path "${prereqSave}" (must match tests/fixtures/oracle/saves/k9/<kebab>.d2s)`,
      )
    }

    const seed = assertIntInRange(rawCell.seed, 1, 0xffffffff, `${cellCtx}.seed`)

    if (rawCell.difficulty !== 1 && rawCell.difficulty !== 2) {
      throw new Act5GuestCatalogValidationError(
        `${cellCtx}.difficulty: must be 1 (Nightmare) or 2 (Hell), got ${String(rawCell.difficulty)}`,
      )
    }
    const difficulty: 1 | 2 = rawCell.difficulty
    coveredDifficulties.add(difficulty)

    let playersX: number | undefined
    if (rawCell.playersX !== undefined) {
      playersX = assertIntInRange(rawCell.playersX, 1, 8, `${cellCtx}.playersX`)
    }

    const maxFrames = assertIntInRange(rawCell.maxFrames, 200, 20000, `${cellCtx}.maxFrames`)

    const goalRaw = assertNonEmptyString(rawCell.goal, `${cellCtx}.goal`)
    if (!GOAL_SET.has(goalRaw)) {
      throw new Act5GuestCatalogValidationError(
        `${cellCtx}.goal: invalid goal "${goalRaw}" (allowed: ${ACT5_GUEST_GOAL_KINDS.join(', ')})`,
      )
    }
    const goal = goalRaw as Act5GuestGoalKind

    if (!Array.isArray(rawCell.targetLevels) || rawCell.targetLevels.length === 0) {
      throw new Act5GuestCatalogValidationError(`${cellCtx}.targetLevels: must be a non-empty array`)
    }
    const targetLevels: number[] = []
    const cellLevelSet = new Set<number>()
    const reachableMonstersOnCellLevels = new Set<number>()
    for (let j = 0; j < rawCell.targetLevels.length; j++) {
      const lvl = assertIntInRange(
        rawCell.targetLevels[j],
        1,
        136,
        `${cellCtx}.targetLevels[${String(j)}]`,
      )
      if (HELL_ONLY_SET.has(lvl)) {
        throw new Act5GuestCatalogValidationError(
          `${cellCtx}.targetLevels[${String(j)}]: Hell-only Pandemonium level L${String(lvl)} is forbidden in Act 5 guest catalog`,
        )
      }
      const lvlRec = pool.levelById.get(lvl)
      if (!lvlRec) {
        throw new Act5GuestCatalogValidationError(
          `${cellCtx}.targetLevels[${String(j)}]: L${String(lvl)} is not an active Act 5 NM/Hell guest-population level (allowed: ${pool.activeLevelIds.join(', ')})`,
        )
      }
      if (cellLevelSet.has(lvl)) {
        throw new Act5GuestCatalogValidationError(
          `${cellCtx}.targetLevels[${String(j)}]: duplicate level L${String(lvl)}`,
        )
      }
      cellLevelSet.add(lvl)
      targetLevels.push(lvl)
      coveredLevels.add(lvl)
      for (const monId of lvlRec.allGuestClasses) {
        reachableMonstersOnCellLevels.add(monId)
      }
    }

    if (!Array.isArray(rawCell.expectedMonsters) || rawCell.expectedMonsters.length === 0) {
      throw new Act5GuestCatalogValidationError(
        `${cellCtx}.expectedMonsters: must be a non-empty array`,
      )
    }
    const expectedMonsters: number[] = []
    const cellMonSet = new Set<number>()
    for (let j = 0; j < rawCell.expectedMonsters.length; j++) {
      const hcIdx = assertIntInRange(
        rawCell.expectedMonsters[j],
        0,
        1000,
        `${cellCtx}.expectedMonsters[${String(j)}]`,
      )
      if (pool.townNpcClassIdSet.has(hcIdx)) {
        throw new Act5GuestCatalogValidationError(
          `${cellCtx}.expectedMonsters[${String(j)}]: town NPC class ${String(hcIdx)} is forbidden`,
        )
      }
      if (NON_SPAWNABLE_NMON_SET.has(hcIdx)) {
        throw new Act5GuestCatalogValidationError(
          `${cellCtx}.expectedMonsters[${String(j)}]: non-spawnable (isSpawn=0) Ancient class ${String(hcIdx)} is forbidden in random guest population`,
        )
      }
      if (!pool.allRequiredGuestMonsterIdSet.has(hcIdx)) {
        throw new Act5GuestCatalogValidationError(
          `${cellCtx}.expectedMonsters[${String(j)}]: monster hcIdx ${String(hcIdx)} is not in the Act 5 NM/Hell spawnable nmon + guest minion pool`,
        )
      }
      if (!reachableMonstersOnCellLevels.has(hcIdx)) {
        throw new Act5GuestCatalogValidationError(
          `${cellCtx}.expectedMonsters[${String(j)}]: monster hcIdx ${String(hcIdx)} does not belong to nmon/guest-minion pools of targetLevels [${targetLevels.join(', ')}]`,
        )
      }
      if (cellMonSet.has(hcIdx)) {
        throw new Act5GuestCatalogValidationError(
          `${cellCtx}.expectedMonsters[${String(j)}]: duplicate monster hcIdx ${String(hcIdx)}`,
        )
      }
      cellMonSet.add(hcIdx)
      expectedMonsters.push(hcIdx)
      coveredMonsters.add(hcIdx)
    }

    if (!Array.isArray(rawCell.expectedSkills) || rawCell.expectedSkills.length === 0) {
      throw new Act5GuestCatalogValidationError(
        `${cellCtx}.expectedSkills: must be a non-empty array`,
      )
    }
    const expectedSkills: number[] = []
    const cellSkillSet = new Set<number>()
    for (let j = 0; j < rawCell.expectedSkills.length; j++) {
      const skId = assertIntInRange(
        rawCell.expectedSkills[j],
        0,
        1000,
        `${cellCtx}.expectedSkills[${String(j)}]`,
      )
      if (!pool.validSkillIdSet.has(skId)) {
        throw new Act5GuestCatalogValidationError(
          `${cellCtx}.expectedSkills[${String(j)}]: unknown Skills.txt ID ${String(skId)}`,
        )
      }
      if (cellSkillSet.has(skId)) {
        throw new Act5GuestCatalogValidationError(
          `${cellCtx}.expectedSkills[${String(j)}]: duplicate skill ID ${String(skId)}`,
        )
      }
      cellSkillSet.add(skId)
      expectedSkills.push(skId)
    }

    const params = validateParams(rawCell.params, pool.validSkillIdSet, cellCtx)

    cells.push({
      cellId,
      group: ACT5_GUEST_GROUP_ID,
      title,
      prereqSave,
      seed,
      difficulty,
      ...(playersX !== undefined ? { playersX } : {}),
      maxFrames,
      goal,
      targetLevels,
      expectedMonsters,
      expectedSkills,
      ...(params !== undefined ? { params } : {}),
    })
  }

  if (options?.requireComplete === true) {
    const missingDiffs = ([1, 2] as const).filter((d) => !coveredDifficulties.has(d))
    if (missingDiffs.length > 0) {
      throw new Act5GuestCatalogValidationError(
        `Act 5 guest catalog incomplete (requireComplete: true): missing difficulties [${missingDiffs.join(', ')}] (must cover both Nightmare=1 and Hell=2)`,
      )
    }

    const missingLevels = pool.activeLevelIds.filter((lvl) => !coveredLevels.has(lvl))
    if (missingLevels.length > 0) {
      throw new Act5GuestCatalogValidationError(
        `Act 5 guest catalog incomplete (requireComplete: true): missing active levels [${missingLevels.join(', ')}]`,
      )
    }

    const missingNmon = pool.spawnableAct5NmonIds.filter((id) => !coveredMonsters.has(id))
    if (missingNmon.length > 0) {
      throw new Act5GuestCatalogValidationError(
        `Act 5 guest catalog incomplete (requireComplete: true): missing ${String(missingNmon.length)} spawnable Act 5 nmon classes [${missingNmon.join(', ')}]`,
      )
    }

    const missingUnlocked = pool.normalUnspawnableUnlockedIds.filter(
      (id) => !coveredMonsters.has(id),
    )
    if (missingUnlocked.length > 0) {
      throw new Act5GuestCatalogValidationError(
        `Act 5 guest catalog incomplete (requireComplete: true): missing Normal-unspawnable unlocked classes [${missingUnlocked.join(', ')}]`,
      )
    }

    const missingMinions = pool.guestMinionIds.filter((id) => !coveredMonsters.has(id))
    if (missingMinions.length > 0) {
      throw new Act5GuestCatalogValidationError(
        `Act 5 guest catalog incomplete (requireComplete: true): missing guest minion classes [${missingMinions.join(', ')}]`,
      )
    }
  }

  return {
    schemaVersion: 1,
    act: 5,
    difficulties: [1, 2],
    group: ACT5_GUEST_GROUP_ID,
    excludedLevels: [...EXCLUDED_HELL_ONLY_LEVEL_IDS],
    cells,
  }
}

export function loadAndValidateAct5GuestCatalog(
  catalogPath = DEFAULT_ACT5_GUEST_CATALOG_PATH,
  poolData?: Act5GuestMonsterPoolData,
  options?: ValidateAct5GuestCatalogOptions,
): Act5GuestCatalogDocument {
  const absPath = resolve(catalogPath)
  if (!existsSync(absPath)) {
    throw new Act5GuestCatalogValidationError(`Act 5 guest catalog file does not exist: ${absPath}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(absPath, 'utf8'))
  } catch (err) {
    throw new Act5GuestCatalogValidationError(
      `Failed to parse Act 5 guest catalog JSON (${absPath}): ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  return validateAct5GuestCatalog(parsed, poolData, options)
}
