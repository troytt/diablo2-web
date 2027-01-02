/**
 * Pure canonical generic/item skill entry builder shared by `ui-model/` and `ui/hotkeys.ts`.
 */

import {
  GENERIC_SKILL_TBL_STRINGS,
  getCanonicalSkillListRow,
  getSkillName,
  isLeftUsableSkill,
  isPassiveSkill,
  type HotkeySkillEntry,
} from '../../common/skills/skills-meta.ts'

/**
 * Builds a canonical `HotkeySkillEntry` for a generic or item skill (`#0..#5`, `#217..#220`, `#350`).
 * Returns `null` for class skills (`6..280` outside `GENERIC_SKILL_TBL_STRINGS`).
 */
export function createCanonicalGenericSkillEntry(
  skillId: number,
  levelOrCharges?: number,
  chargesArg?: number,
): HotkeySkillEntry | null {
  if (!(skillId in GENERIC_SKILL_TBL_STRINGS)) {
    return null
  }
  const isScrollOrTome = skillId >= 217 && skillId <= 220
  const resolvedCharges =
    chargesArg !== undefined
      ? chargesArg
      : isScrollOrTome && levelOrCharges !== undefined
        ? levelOrCharges
        : undefined
  const meta = getCanonicalSkillListRow(skillId, resolvedCharges !== undefined && isScrollOrTome)
  const entry: HotkeySkillEntry = {
    skillId,
    name: getSkillName(skillId, 'ENG'),
    nameZh: getSkillName(skillId, 'CHI'),
    level: 1,
    manaCost: 0,
    leftUsable: isLeftUsableSkill(skillId),
    rightUsable: !isPassiveSkill(skillId),
    listRow: meta,
    reqlevel: 1,
    ...(resolvedCharges !== undefined ? { charges: resolvedCharges } : {}),
    ...(isScrollOrTome ? { isItemSkill: true } : {}),
  }
  return entry
}
