/**
 * `#2067`: catalog goal runner registry for the multi-Act bot batch runner.
 *
 * `tools/oracle/run-bot-parity-batch.ts` resolves the runner of a catalog cell here, keyed by the
 * cell's Act scope and goal kind. A per-Act goal module (`goals-act2.ts`, ...) makes its goals
 * runnable by calling `registerCatalogGoalRunner` for its scope; the batch runner itself does not
 * have to change. This module only stores functions: it sends no packet and reads no kernel state.
 */

import {
  ACT_GROUP_IDS_BY_SCOPE,
  type ActCatalogCell,
  type MultiActBotGoalKind,
} from '../act-catalog-schema.ts'
import { ALL_ACT_SCOPES, type ActScope } from '../extract-act-catalog-data.ts'
import type { BotDriver } from './bot-driver.ts'

/** Result of running one catalog cell goal (structurally the K7 `Act1GoalRunSummary`). */
export interface CatalogGoalRunSummary {
  readonly cellId: string
  readonly goal: MultiActBotGoalKind
  readonly framesUsed: number
  readonly visitedLevels: readonly number[]
  readonly finalAreaId: number
  readonly questCheckpoints: number
  readonly notes: readonly string[]
}

export type CatalogGoalRunner = (driver: BotDriver, cell: ActCatalogCell) => CatalogGoalRunSummary

const runnersByKey = new Map<string, CatalogGoalRunner>()

function registryKey(scope: ActScope, goal: MultiActBotGoalKind): string {
  return `${String(scope)}:${goal}`
}

/** Act scope that owns a catalog group (`G1..G6` -> 1, `A2G1..` -> 2, ..., `COW` -> `'cow'`). */
export function catalogGroupToActScope(group: string): ActScope {
  for (const scope of ALL_ACT_SCOPES) {
    if ((ACT_GROUP_IDS_BY_SCOPE[scope] as readonly string[]).includes(group)) return scope
  }
  throw new RangeError(`Unknown catalog group ${JSON.stringify(group)}`)
}

/**
 * Register (or replace) the runner for `goal` in `scope`. A later registration for the same
 * scope and goal wins, so an Act-specific module can replace a generic fallback.
 */
export function registerCatalogGoalRunner(
  scope: ActScope,
  goal: MultiActBotGoalKind,
  runner: CatalogGoalRunner,
): void {
  runnersByKey.set(registryKey(scope, goal), runner)
}

/** The registered runner for `cell`, or `undefined` when its scope has none for that goal. */
export function resolveCatalogGoalRunner(cell: ActCatalogCell): CatalogGoalRunner | undefined {
  return runnersByKey.get(registryKey(catalogGroupToActScope(cell.group), cell.goal))
}

/** Sorted `scope:goal` keys that currently have a runner (for diagnostics and tests). */
export function listRegisteredCatalogGoalRunners(): string[] {
  return [...runnersByKey.keys()].sort()
}
