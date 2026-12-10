/**
 * Registry for the `Skills.txt` `srvdofunc` table dispatcher (`D2Game 0x6FD274A8[idx]`) used by
 * triggered skills (`SKILLS_CastTriggeredSkillCore113c`, `D2Game 0x6FD114F0`).
 *
 * Kept in a leaf module: the dispatcher is registered while the skill-handler modules are still
 * being initialised (import cycle), so the slot must not live in one of them.
 */

import type { Memory113c } from '../mem/sparse-memory.ts'

export type TriggeredSkillSrvDoDispatcher113c = (
  m: Memory113c,
  pGame: number,
  pUnit: number,
  wDoFuncIdx: number,
  nSkillId: number,
  nSkillLevel: number,
) => number

let triggeredSkillSrvDoDispatcher113c: TriggeredSkillSrvDoDispatcher113c | null = null

/**
 * Without a registered dispatcher `SKILLS_ExecuteSkillDoFunc113c` only knows do-funcs 1 / 20 / 65
 * and every other item proc (e.g. chance-to-cast Enchant, do-func 46) silently does nothing.
 */
export function registerTriggeredSkillSrvDoDispatcher113c(
  fn: TriggeredSkillSrvDoDispatcher113c | null,
): void {
  triggeredSkillSrvDoDispatcher113c = fn
}

export function getTriggeredSkillSrvDoDispatcher113c(): TriggeredSkillSrvDoDispatcher113c | null {
  return triggeredSkillSrvDoDispatcher113c
}
