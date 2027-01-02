/**
 * Shared Diablo II v1.13c skill bonus level formula (`D2Common.dll` `0x6FD9FCB0`
 * `SKILLS_GetSkillBonusLevel` & `0x6FDA05C0` `SKILLS_EvaluateSkillLevel`).
 *
 * Used by both `stat-engine.ts` and `hud-skill-bonuses.ts` so character-sheet combat math,
 * passive injection, skill tree, and speedbar cannot drift:
 * - `stat 127` (`item_allskills`) + Skill Shrine (`+2` when active) + `serverBonus` (`pSkill+0x2C`)
 * - Same class only (`skill.charclass === unitClass`):
 *     `stat 83` (`item_addclassskills`, layer = `classId`)
 *   + `stat 188` (`item_addskill_tab`, layer = `skillPage - 1 + 8 * classId`, only when `skillPage !== 0`)
 *   + `min(3, stat 97)` (`item_nonclassskill`, layer = `skillId`)
 * - Off-class / non-class:
 *     `stat 97` (`item_nonclassskill`, layer = `skillId`, uncapped)
 * - Unconditional (regardless of class):
 *     `stat 126` (`item_elemskill`, layer = `EType`, when skill has an elemental type)
 *   + `stat 107` (`item_singleskill`, layer = `skillId`)
 */

/** `Experience.txt` `MaxLvl` clamp applied by `SKILLS_EvaluateSkillLevel` (`D2Common:0x6FDA05C0`). */
export const MAX_EFFECTIVE_SKILL_LEVEL_113C = 99

export interface SkillBonusLevelInputs113c {
  readonly allSkills: number
  readonly shrineBonus?: number | undefined
  readonly serverBonus?: number | undefined
  readonly isSameClass: boolean
  readonly classSkills: number
  readonly tabSkills: number
  readonly hasSkillPage: boolean
  readonly oskill: number
  readonly elemSkills: number
  readonly hasElemType: boolean
  readonly singleSkill: number
}

export function computeSkillBonusLevel113c(input: SkillBonusLevelInputs113c): number {
  let total =
    input.allSkills +
    (input.shrineBonus ?? 0) +
    (input.serverBonus ?? 0)

  if (input.isSameClass) {
    total += input.classSkills
    if (input.hasSkillPage) {
      total += input.tabSkills
    }
    total += input.oskill > 3 ? 3 : input.oskill
  } else {
    total += input.oskill
  }

  if (input.hasElemType) {
    total += input.elemSkills
  }

  return total + input.singleSkill
}

export function clampEffectiveSkillLevel113c(level: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0
  const n = Math.trunc(level)
  return n > MAX_EFFECTIVE_SKILL_LEVEL_113C ? MAX_EFFECTIVE_SKILL_LEVEL_113C : n
}
