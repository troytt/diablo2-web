/** Shared character name validation and unlocked difficulty helpers for front-end flow modules. */

import type { GameDifficulty, RosterCharacter } from './types.ts'

/**
 * Count the total number of hyphen (`'-'`) and underscore (`'_'`) characters in `text`
 * (`D2Launch.dll` @ `0x6fa52310` `CHARCREATE_CountHyphenUnderscore`).
 */
function countHyphenUnderscore(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '-' || ch === '_') {
      count += 1
    }
  }
  return count
}

/**
 * Per-keystroke character name filter (`D2Launch.dll` @ `0x6fa52360` `CHARCREATE_CharNameFilter`):
 * - Maximum length 15 characters
 * - Accepts ASCII letters `A-Z` and `a-z`
 * - Rejects digits `0-9` and all other punctuation/spaces
 * - Accepts `'-'` or `'_'` ONLY if `currentText.length > 0` (not the first char) AND
 *   `countHyphenUnderscore(currentText) < 1` (at most 1 hyphen or underscore total).
 */
export function canAcceptCharNameChar(currentText: string, ch: string): boolean {
  if (ch.length !== 1 || currentText.length >= 15) return false
  const code = ch.charCodeAt(0)
  const isUpper = code >= 0x41 && code <= 0x5a
  const isLower = code >= 0x61 && code <= 0x7a
  if (isUpper || isLower) return true
  if (ch === '-' || ch === '_') {
    return currentText.length > 0 && countHyphenUnderscore(currentText) < 1
  }
  return false
}

/**
 * Validate character name per `D2Launch.dll` (`0x6fa54710` `CHARCREATE_OnCharNameChange` & `0x6fa52360`):
 * - 2 to 15 characters
 * - Only ASCII letters (`A-Z`, `a-z`), `'-'`, or `'_'` (digits `0-9` are forbidden)
 * - First and last character cannot be `'-'` or `'_'`
 * - Total count of `'-'` and `'_'` combined must be `< 2` (at most 1).
 */
export function isValidCharacterName(name: string): boolean {
  if (name.length < 2 || name.length > 15) return false
  if (!/^[A-Za-z_-]+$/.test(name)) return false
  const first = name[0]
  const last = name[name.length - 1]
  if (first === '-' || first === '_' || last === '-' || last === '_') return false
  if (countHyphenUnderscore(name) >= 2) return false
  return true
}

/**
 * Determine the highest unlocked difficulty for a character per 1.13c `D2Multi.dll` (`0x6f9e5182..0x6f9e52cd`):
 * - Expansion (`isExpansion === true`, 5 acts/difficulty):
 *   - `progression >= 10` -> `'hell'`
 *   - `progression >= 5`  -> `'nightmare'`
 *   - otherwise           -> `'normal'`
 * - Classic (`isExpansion === false`, 4 acts/difficulty):
 *   - `progression >= 8`  -> `'hell'`
 *   - `progression >= 4`  -> `'nightmare'`
 *   - otherwise           -> `'normal'`
 */
export function getCharacterMaxDifficulty(
  char: Pick<RosterCharacter, 'isExpansion' | 'progression' | 'maxDifficulty'> | undefined,
): GameDifficulty {
  if (!char) return 'normal'
  if (char.maxDifficulty) return char.maxDifficulty
  const prog = char.progression ?? 0
  if (char.isExpansion) {
    if (prog >= 10) return 'hell'
    if (prog >= 5) return 'nightmare'
    return 'normal'
  }
  if (prog >= 8) return 'hell'
  if (prog >= 4) return 'nightmare'
  return 'normal'
}

export function isDifficultyUnlocked(
  char: Pick<RosterCharacter, 'isExpansion' | 'progression' | 'maxDifficulty'> | undefined,
  difficulty: GameDifficulty,
): boolean {
  if (difficulty === 'normal') return true
  const maxDiff = getCharacterMaxDifficulty(char)
  if (difficulty === 'nightmare') return maxDiff === 'nightmare' || maxDiff === 'hell'
  return maxDiff === 'hell'
}
