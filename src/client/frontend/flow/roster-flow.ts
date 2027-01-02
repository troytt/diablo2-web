/** Character roster conversion, expiration formatting, selection, scrolling, and online list sync. */

import {
  CAMPFIRE_CLASS_SPECS,
  CAMPFIRE_TO_CHAR_CLASS_ID,
  CHAR_CLASS_ID_TO_CAMPFIRE,
  resetHeroAvatarAnims,
} from './campfire-layout.ts'
import { enterCharCreate } from './char-create-flow.ts'
import { closeConfirmDialog } from './confirm-dialogs.ts'
import { resetLobbyGameFormState } from './lobby-games-flow.ts'
import { resolveClassNameByTbl, resolveStringByTblId } from './localization.ts'
import { getCharacterMaxDifficulty, isDifficultyUnlocked } from './shared.ts'
import type {
  BnetFlowState,
  CampfireClassId,
  RosterCharacter,
} from './types.ts'
import { parseMcpAvatarStatstring } from '../statstring-avatar.ts'
import { characterTitle113c } from '../../session/game-completion-113c.ts'

/**
 * Compute remaining days until character expiration (`D2Launch.dll` @ `0x6fa4b273`):
 * `days = floor((expiresAtSec - nowSec) / 86400)`. Returns `undefined` when `expiresAtSec` is absent or `0`.
 */
export function computeCharacterExpirationDays(
  expiresAtSec:
    | number
    | { readonly expiresAt?: number | undefined; readonly expiresAtSec?: number | undefined }
    | undefined,
  nowSec: number = Math.floor(Date.now() / 1000),
): number | undefined {
  const rawExpires =
    typeof expiresAtSec === 'number'
      ? expiresAtSec
      : expiresAtSec?.expiresAtSec ?? expiresAtSec?.expiresAt
  if (rawExpires === undefined || !Number.isFinite(rawExpires) || rawExpires <= 0) {
    return undefined
  }
  const diffSec = rawExpires - nowSec
  if (diffSec <= 0) return 0
  return Math.floor(diffSec / 86400)
}

/**
 * Format character expiration banner text per `D2Launch.dll` `0x6fa4b273..0x6fa4b30d`:
 * - Only displayed when `daysRemaining <= 60` (`cmp edx, 0x3c; ja skip`).
 * - `daysRemaining <= 0` -> `.tbl` `11134` (`"Character Expired"`, `isUrgent: true`)
 * - `daysRemaining === 1` -> `.tbl` `11132` (`"Expires Today"`, `isUrgent: true`)
 * - `2 <= daysRemaining <= 60` -> `.tbl` `11133` (`"Expires in %d days"`, `isUrgent: daysRemaining < 15`)
 */
export function formatCharacterExpirationText(
  daysRemaining: number | undefined,
  strings?: Readonly<Record<string, unknown>>,
): {
  readonly text: string
  readonly tblId: 11132 | 11133 | 11134
  readonly isUrgent: boolean
} | null {
  if (daysRemaining === undefined || !Number.isFinite(daysRemaining) || daysRemaining > 60) {
    return null
  }
  const days = Math.floor(daysRemaining)
  if (days <= 0) {
    return {
      text: resolveStringByTblId(strings, 11134, 'characterExpired'),
      tblId: 11134,
      isUrgent: true,
    }
  }
  if (days === 1) {
    return {
      text: resolveStringByTblId(strings, 11132, 'expiresToday'),
      tblId: 11132,
      isUrgent: true,
    }
  }
  const pattern = resolveStringByTblId(strings, 11133, 'expiresInDays')
  const text = pattern.replace('%d', String(days))
  return {
    text,
    tblId: 11133,
    isUrgent: days < 15,
  }
}

/**
 * Confirm Character Selection (`OK` button or double-click on Stage 4):
 * Transitions to Stage 5 (`bnet_lobby`) with the Create Game sub-panel open.
 * Per `D2Multi.dll` (`0x6f9e4bc0` & `0x6f9e533f..0x6f9e535c`), `gameName` and `gameDescription`
 * are never prefilled, and `difficulty` is clamped to the character's unlocked difficulties.
 */
export function confirmCharacterSelect(state: BnetFlowState): boolean {
  if (state.stage !== 'char_select') return false
  const selected = state.roster[state.selectedSlotIndex]
  if (!selected) return false
  closeConfirmDialog(state)
  if (state.playMode === 'single') {
    if (!isDifficultyUnlocked(selected, state.difficulty)) {
      state.difficulty = 'normal'
    }
    state.stage = 'door_loading'
    state.stageTicks = 0
    state.doorFrame = 0
    state.sceneReady = false
    state.activeInput = null
    return true
  }
  state.stage = 'bnet_lobby'
  state.stageTicks = 0
  state.lobbySubPanel = 'create'
  resetLobbyGameFormState(state)
  if (!isDifficultyUnlocked(selected, state.difficulty)) {
    state.difficulty = 'normal'
  }
  state.activeInput = 'gameName'
  resetHeroAvatarAnims(state)
  return true
}

/**
 * Select a character slot on `char_select`, ensuring scroll visibility and resetting any open
 * character confirmation or difficulty dialog when the selection changes.
 */
export function selectCharSelectSlot(state: BnetFlowState, slotIndex: number): boolean {
  if (state.roster.length === 0) {
    closeConfirmDialog(state)
    state.singlePlayerDifficultyDialogOpen = false
    return false
  }
  const clamped = Math.max(0, Math.min(state.roster.length - 1, slotIndex))
  const changed = state.selectedSlotIndex !== clamped
  state.selectedSlotIndex = clamped
  ensureCharSelectSlotVisible(state, clamped)
  if (changed) {
    closeConfirmDialog(state)
    state.singlePlayerDifficultyDialogOpen = false
  }
  return changed
}

/**
 * Resolve the 1.13c character title prefix (`D2Win.dll` `#10205` @ `0x6f8ebd00` -> `0x6f8ebb50`)
 * for a character selection slot (`D2Launch.dll` @ `0x6fa4af00`) or Battle.net lobby banner
 * (`D2Multi.dll` @ `0x6f9db42a`). Returns `""` when the character has not yet earned a title,
 * or the canonical English title with a trailing space (e.g. `"Patriarch "`, `"Matriarch "`).
 */
export function getRosterCharacterTitle(
  char: Pick<RosterCharacter, 'classId' | 'progression' | 'isHardcore' | 'isExpansion'>,
): string {
  const charClass = CAMPFIRE_TO_CHAR_CLASS_ID[char.classId]
  if (charClass === undefined) return ''
  const progression = (char.progression ?? 0) & 0x1f
  return characterTitle113c(charClass, progression, char.isHardcore, char.isExpansion)
}

const CLASS_CODE_TO_CAMPFIRE: Readonly<Record<string, CampfireClassId>> = {
  ama: 'am',
  sor: 'so',
  nec: 'ne',
  pal: 'pa',
  bar: 'ba',
  dru: 'dz',
  ass: 'as',
} as const

export function charSummaryToRosterCharacter(
  summary: {
    readonly name: string
    readonly charClass?: number | undefined
    readonly classId?: number | CampfireClassId | string | undefined
    readonly level: number
    readonly expansion?: boolean | undefined
    readonly hardcore?: boolean | undefined
    readonly ladder?: boolean | undefined
    readonly progression?: number | undefined
    readonly difficulty?: 0 | 1 | 2 | undefined
    readonly expiresAt?: number | undefined
    readonly expiresAtSec?: number | undefined
    readonly equipmentGraphics?: Uint8Array | undefined
    readonly rawStatString?: Uint8Array | undefined
    readonly statstring?: Uint8Array | undefined
  },
  options?: {
    readonly nowSec?: number | undefined
    readonly strings?: Readonly<Record<string, unknown>> | undefined
  },
): RosterCharacter {
  const rawClass = summary.charClass ?? summary.classId
  const classId: CampfireClassId | undefined =
    typeof rawClass === 'string'
      ? (CLASS_CODE_TO_CAMPFIRE[rawClass] ?? (rawClass as CampfireClassId))
      : typeof rawClass === 'number'
        ? CHAR_CLASS_ID_TO_CAMPFIRE[rawClass]
        : undefined
  if (!classId || !(classId in CAMPFIRE_CLASS_SPECS)) {
    throw new Error(`MCP character "${summary.name}" has unknown class id ${String(rawClass)}`)
  }
  if (!Number.isInteger(summary.level) || summary.level < 1 || summary.level > 99) {
    throw new Error(
      `MCP character "${summary.name}" has invalid or missing level ${String(summary.level)}`,
    )
  }

  const statBytes = summary.rawStatString ?? summary.statstring
  let progression: number | undefined = summary.progression
  if (
    progression === undefined &&
    statBytes instanceof Uint8Array &&
    statBytes.length > 27 &&
    statBytes[27] !== 0xff
  ) {
    progression = (statBytes[27]! >>> 1) & 0x1f
  }
  if (
    progression === undefined ||
    !Number.isInteger(progression) ||
    progression < 0 ||
    progression > 31
  ) {
    throw new Error(
      `MCP character "${summary.name}" is missing required numeric progression in statstring`,
    )
  }

  const isExpansion = summary.expansion ?? true
  const isHardcore = summary.hardcore ?? false
  const isLadder = summary.ladder ?? true
  const expiresAtSec = summary.expiresAtSec ?? summary.expiresAt
  const spec = CAMPFIRE_CLASS_SPECS[classId]
  const maxDifficulty = getCharacterMaxDifficulty({
    isExpansion,
    progression,
  })
  const expirationDays = computeCharacterExpirationDays(expiresAtSec, options?.nowSec)
  const avatarDesc = parseMcpAvatarStatstring(statBytes, spec.id, summary.equipmentGraphics)

  return {
    id: `${spec.heroToken}-${summary.name}`,
    name: summary.name,
    classId: spec.id,
    heroToken: spec.heroToken,
    className: resolveClassNameByTbl(spec.id, options?.strings),
    level: summary.level,
    isExpansion,
    isHardcore,
    isLadder,
    progression,
    maxDifficulty,
    ...(expiresAtSec !== undefined ? { expiresAt: expiresAtSec, expiresAtSec } : {}),
    ...(expirationDays !== undefined ? { expirationDays } : {}),
    ...(statBytes ? { statstring: statBytes } : {}),
    ...(summary.equipmentGraphics ? { equipmentGraphics: summary.equipmentGraphics } : {}),
    components: avatarDesc.components,
    componentColors: avatarDesc.componentColors,
    weaponClass: avatarDesc.weaponClass,
    avatarDesc,
    createdAt: Date.now(),
  }
}

/**
 * Compute the `char_select` scrollbar maximum steps (`D2Launch.dll` `0x6fa4d56b..0x6fa4d59e`,
 * passed to `D2Win.#10160` @ `0x6f8e86e0`): `0` when `rosterLength <= 8`, otherwise
 * `ceil((rosterLength - 8) / 2)` (each step scrolls 1 row = 2 character slots).
 */
export function getCharSelectMaxScrollStep(rosterLength: number): number {
  if (!Number.isFinite(rosterLength) || rosterLength <= 8) return 0
  return Math.ceil((rosterLength - 8) / 2)
}

/**
 * Scroll the `char_select` 2x4 viewport by `deltaRows` rows (`D2Launch.dll` `0x6fa4c250`:
 * `step = clamp(step + deltaRows, 0, maxSteps); charSelectScrollOffset = step * 2`).
 */
export function scrollCharSelectRoster(state: BnetFlowState, deltaRows: number): number {
  const maxSteps = getCharSelectMaxScrollStep(state.roster.length)
  const curStep = Math.floor(Math.max(0, state.charSelectScrollOffset ?? 0) / 2)
  const nextStep = Math.max(0, Math.min(maxSteps, curStep + Math.trunc(deltaRows)))
  const nextOffset = nextStep * 2
  state.charSelectScrollOffset = nextOffset
  return nextOffset
}

/**
 * Ensure `slotIndex` falls inside the visible 8-slot window `[charSelectScrollOffset, charSelectScrollOffset + 7]`.
 */
export function ensureCharSelectSlotVisible(
  state: BnetFlowState,
  slotIndex: number = state.selectedSlotIndex,
): number {
  const maxSteps = getCharSelectMaxScrollStep(state.roster.length)
  let step = Math.max(
    0,
    Math.min(maxSteps, Math.floor(Math.max(0, state.charSelectScrollOffset ?? 0) / 2)),
  )
  if (slotIndex >= 0 && slotIndex < state.roster.length) {
    const row = Math.floor(slotIndex / 2)
    if (row < step) {
      step = row
    } else if (row >= step + 4) {
      step = Math.min(maxSteps, row - 3)
    }
  }
  const offset = step * 2
  state.charSelectScrollOffset = offset
  return offset
}

export function applyOnlineCharactersToFlowState(
  state: BnetFlowState,
  characters: readonly {
    readonly name: string
    readonly charClass: number
    readonly level: number
    readonly expansion: boolean
    readonly hardcore: boolean
    readonly ladder: boolean
    readonly progression?: number | undefined
    readonly difficulty?: 0 | 1 | 2 | undefined
    readonly expiresAt?: number | undefined
    readonly equipmentGraphics?: Uint8Array | undefined
    readonly rawStatString?: Uint8Array | undefined
  }[],
  options?: {
    readonly stayOnCharSelect?: boolean | undefined
    readonly preserveSelectedName?: string | undefined
  },
): void {
  state.onlineConnected = true
  state.popupModal = null
  state.popup = null
  closeConfirmDialog(state)
  state.singlePlayerDifficultyDialogOpen = false
  state.roster = characters.map((ch) => charSummaryToRosterCharacter(ch))
  const preservedIdx = options?.preserveSelectedName
    ? state.roster.findIndex(
        (c) => c.name.toLowerCase() === options.preserveSelectedName!.toLowerCase(),
      )
    : -1
  state.selectedSlotIndex = preservedIdx >= 0 ? preservedIdx : 0
  state.charSelectScrollOffset = 0
  ensureCharSelectSlotVisible(state, state.selectedSlotIndex)
  if (state.roster.length === 0 && !options?.stayOnCharSelect) {
    enterCharCreate(state)
  } else {
    state.stage = 'char_select'
    state.stageTicks = 0
    state.activeInput = null
    resetHeroAvatarAnims(state)
  }
}
