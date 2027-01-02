/**
 * Golden-vector format of the P5.3 function-level oracle sweep
 * (`tests/fixtures/oracle/formulas/<category>.ndjson`).
 *
 * Pure schema types and environment-hydration helpers shared by active kernel
 * parity tests (e.g. `tests/oracle/k3/exitgate-skillcalc-vectors.test.ts` and
 * `tests/oracle/formula-sweep.test.ts`).
 *
 * File = header line ({@link FnFileHeader}) + one {@link FnLine} per line.
 */

export const CATEGORY_IDS = ['skills', 'skilleval', 'primitives', 'stats', 'hit', 'block', 'resist', 'steal', 'anim', 'exp', 'dmg', 'frames'] as const
/** Categories whose lines carry an argument list `a` and one oracle value. */
export const COMBAT_CATEGORIES: ReadonlySet<string> = new Set(['stats', 'hit', 'block', 'resist', 'steal', 'anim', 'exp', 'dmg', 'frames'])
export type CategoryId = (typeof CATEGORY_IDS)[number]

export interface SkillEnv {
  readonly hard: ReadonlyMap<number, number>
  readonly stats: ReadonlyMap<number, number>
}

export type SkillFn = 'skcalc' | 'skform' | 'elmin' | 'elmax' | 'elen' | 'phmin' | 'phmax' | 'tohit' | 'rawmana'

export type SkillEvalFn = 'eval.minElemDmg256' | 'eval.maxElemDmg256' | 'eval.toHitBonusPct' | 'eval.rawManaCost256' | 'eval.minPhysDmg' | 'eval.maxPhysDmg'

export type PrimFn = 'muldiv' | 'muldiv.fog' | 'muldiv.game' | 'dimret' | 'band5'

export type CombatFn =
  | 'ar' | 'def' | 'block' | 'vit.maxhp' | 'vit.maxstamina' | 'ene.maxmana'
  | 'levelup.maxhp' | 'levelup.maxmana' | 'levelup.maxstamina' | 'levelup.statpts' | 'levelup.newskills'
  | 'hit' | 'resist' | 'steal.life' | 'steal.mana' | 'diminish' | 'explvl' | 'expratio'

export type DmgFn = 'dmg.phys' | 'dmg.elem' | 'dmg.total' | 'dmg.absorb'

export type AnimFn = 'animdata.frames' | 'animdata.speed' | 'animdata.action' | 'anim.speed' | 'anim.ticks'

export interface FnFileHeader {
  readonly schema: 'd2oracle-fn/1'
  readonly seed: number
  readonly cat?: CategoryId
  /** Player accrued stats (#10973 layer 0) at harness start, non-zero only. */
  readonly stats: readonly (readonly [number, number])[]
  /** Native skill hard levels (pSkill+0x28) at harness start, non-zero only. */
  readonly hard: readonly (readonly [number, number])[]
}

export interface FnLine {
  readonly cat: CategoryId
  readonly f: SkillFn | SkillEvalFn | PrimFn | CombatFn | DmgFn | AnimFn
  /** skills/skilleval: skill id, argument (code / field offset / mastery flag), first level. */
  readonly s?: number
  readonly x?: number
  readonly lo?: number
  /** skills/skilleval: hard-level overrides and accrued-stat overrides for this line. */
  readonly h?: readonly (readonly [number, number])[]
  readonly st?: readonly (readonly [number, number])[]
  /** primitives: oracle argument list. */
  readonly a?: readonly number[]
  /** Oracle results: one per level (lo, lo+1, ...) or a single value; "fault" if the call faulted. */
  readonly v: readonly (number | string)[]
  /** Mismatch ids (docs/oracle/P5-formula-sweep.md) present on this line. */
  readonly mm?: readonly string[]
}

export interface BaseEnv {
  readonly stats: ReadonlyMap<number, number>
  readonly hard: ReadonlyMap<number, number>
}

export function envFromHeader(h: FnFileHeader): BaseEnv {
  return { stats: new Map(h.stats.map(([k, v]) => [k, v])), hard: new Map(h.hard.map(([k, v]) => [k, v])) }
}

export function lineEnv(base: BaseEnv, l: FnLine): SkillEnv {
  const hard = new Map(base.hard)
  for (const [k, v] of l.h ?? []) hard.set(k, v)
  const stats = new Map(base.stats)
  for (const [k, v] of l.st ?? []) stats.set(k, v)
  return { hard, stats }
}

export function lineValueCount(l: FnLine): number {
  return l.v.length
}
