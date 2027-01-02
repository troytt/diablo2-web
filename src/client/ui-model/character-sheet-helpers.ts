/**
 * Pure character-sheet skill-block naming and hovered-monster combat stat lookup helpers
 * shared between `ui-model/` and `ui/character-sheet.ts`.
 */

import { SKILL_DESC_BY_SKILL_ID } from '../../common/data/skilldesc-table.ts'
import { getSkillName } from '../../common/skills/skills-meta.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../common/units/monstats2-flags.ts'
import { MONLVL_113C_ROWS, MONSTATS_113C_ROWS } from '../../common/units/monstats-113c-data.ts'
import type { TblLang } from '../i18n/lang.ts'

/**
 * Ground Truth (`D2Client.dll 0x6FADFD30`): the attack block's skill name is `SkillDesc.txt` `str alt`
 * (string id at SkillDesc+0x0E, after str name/short/long at +0x08/+0x0A/+0x0C -> D2Lang #10003), upper-cased in
 * place by `0x6FB6E800` (D2Lang case table for code units below 0x100; others unchanged), e.g. "KICK TARGET",
 * "BATTLE CMD", "AMPLIFY".
 */
export function getCharSheetSkillBlockName(skillId: number, lang: TblLang): string {
  const rec = SKILL_DESC_BY_SKILL_ID[skillId]
  const text = rec?.strAlt ?? rec?.strName
  const raw = text ? (lang === 'ENG' ? text.en : text.zh) : getSkillName(skillId, lang)
  let out = ''
  for (const ch of raw) {
    const up = ch.toUpperCase()
    out += ch.charCodeAt(0) < 0x100 && up.length === 1 && up.charCodeAt(0) < 0x100 ? up : ch
  }
  return out
}

export const DEFAULT_LAST_MONSTER_CLASS_ID_113C = 0x13

/**
 * `D2Client.dll 0x6FB01A2A..0x6FB01A75`: updates `[0x6FBA2188]` only for monsters with
 * `!npc` (`MonStats +0x0D` bit 0), `align !== 1` (`MonStats +0x4C`), and `isAtt` (`MonStats2` bit 9).
 */
export function shouldTrackHoveredMonster113c(classId: number): boolean {
  const row = MONSTATS_113C_ROWS[classId]
  if (!row || row.npc || row.align === 1) return false
  return hasMonStats2Flag(classId, MONSTATS2_FLAGINDEX.ISATT)
}

/**
 * `D2Client.dll 0x6FB01A2A..0x6FB01A75`: updates `[0x6FBA218C]` (defense hover tooltip target)
 * only when {@link shouldTrackHoveredMonster113c} holds AND `inert` (`MonStats2` bit 17) is clear.
 */
export function shouldTrackDefenseMonster113c(classId: number): boolean {
  return shouldTrackHoveredMonster113c(classId) && !hasMonStats2Flag(classId, MONSTATS2_FLAGINDEX.INERT)
}

export interface MonsterHoverCombatStats113c {
  readonly classId: number
  readonly nameKey: string
  readonly level: number
  readonly attackRating: number
  readonly defense: number
}

/**
 * `D2Client.dll 0x6FB6C520..0x6FB6C6A5` & `D2Common.#11089` (`0x6FDA4A00`):
 * computes a monster's hover-tooltip level, attack rating (probing `a1.th` -> `a2.th` -> `s1.th`),
 * and defense from `MonStats` and `MonLvl`.
 * - `useLadder = (gameType >= 2 && gameType <= 3) ? Boolean(ladder) : true`.
 * - `noRatio` bypasses the `* monLvl / 100` scaling.
 * - Classic NM/Hell (`align !== 1 && expansion === false && diff !== 0`): `ar = trunc(ar * 10 / 15)` (`0x6FB6C69B`).
 */
export function computeMonsterHoverCombatStats113c(
  classId: number,
  difficulty: number,
  options?: {
    readonly expansion?: boolean | undefined
    readonly ladder?: boolean | undefined
    readonly gameType?: number | undefined
  },
): MonsterHoverCombatStats113c | null {
  const row = MONSTATS_113C_ROWS[classId]
  if (!row) return null
  const diff = difficulty === 2 ? 2 : difficulty === 1 ? 1 : 0
  const level = Math.max(1, row.level[diff] ?? row.level[0] ?? 1)
  const monLvl =
    MONLVL_113C_ROWS[level]?.level === level
      ? MONLVL_113C_ROWS[level]
      : MONLVL_113C_ROWS.find((r) => r.level === level)
  const gt = options?.gameType
  const useLadder = gt !== undefined && gt >= 2 && gt <= 3 ? Boolean(options?.ladder) : true
  const thBase = (useLadder ? monLvl?.lTh[diff] : monLvl?.th[diff]) ?? 0
  const acBase = (useLadder ? monLvl?.lAc[diff] : monLvl?.ac[diff]) ?? 0
  const rawTh = row.a1.th[diff] || row.a2.th[diff] || row.s1.th[diff] || 0
  let attackRating = row.noRatio ? rawTh : Math.trunc((rawTh * thBase) / 100)
  if (row.align !== 1 && options?.expansion === false && diff !== 0) {
    attackRating = Math.trunc((attackRating * 10) / 15)
  }
  const rawAc = row.ac[diff] ?? 0
  let defense = row.noRatio ? rawAc : Math.trunc((rawAc * acBase) / 100)
  // D2Client.dll 0x6FB6CC76..0x6FB6CC9B: Classic NM/Hell monster defense scaled by trunc(def * 10 / 12).
  if (row.align !== 1 && options?.expansion === false && diff !== 0) {
    defense = Math.trunc((defense * 10) / 12)
  }
  return {
    classId,
    nameKey: row.nameStr,
    level,
    attackRating,
    defense,
  }
}
