/** Front-end character confirmation dialog and Single Player difficulty dialog state transitions. */

import { isDifficultyUnlocked, isValidCharacterName } from './shared.ts'
import type {
  BnetFlowState,
  FrontendConfirmDialogState,
  FrontendConfirmFocus,
  GameDifficulty,
} from './types.ts'

/**
 * Single Player "SELECT DIFFICULTY" dialog layout (`D2Launch.dll` `.data` `0x6fa62ea0..0x6fa62f90`,
 * created by `0x6fa4a700`). D2Win control records store the bottom `y`; `y` below is the top edge.
 * - Frame `ui\CharSelect\DifficultyLevels.dc6` (256 + 70 x 200) at `(237, 400 - 200)`.
 * - Title `.tbl` 10019, Font24, centered in the `(264, 260 - 35, 272, 35)` text box, line colour 7.
 * - `WideButtonBlank` 272x35 buttons: `.tbl` 10018 NORMAL (`VK 'R'`), 10017 NIGHTMARE (`VK 'N'`),
 *   10016 HELL (`VK 'H'`); an off-screen `VK_ESCAPE` button (`0x6fa53a00`) closes the dialog.
 */
export const SINGLE_PLAYER_DIFFICULTY_DIALOG_113C = {
  frame: { x: 237, y: 200, w: 326, h: 200 },
  title: { x: 264, y: 225, w: 272, h: 35, tblId: 10019, color: 7 },
  buttons: [
    { difficulty: 'normal', x: 264, y: 262, w: 272, h: 35, tblId: 10018, hotkey: 'r' },
    { difficulty: 'nightmare', x: 264, y: 305, w: 272, h: 35, tblId: 10017, hotkey: 'n' },
    { difficulty: 'hell', x: 264, y: 348, w: 272, h: 35, tblId: 10016, hotkey: 'h' },
  ],
} as const satisfies {
  readonly frame: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  readonly title: {
    readonly x: number
    readonly y: number
    readonly w: number
    readonly h: number
    readonly tblId: number
    readonly color: number
  }
  readonly buttons: readonly {
    readonly difficulty: GameDifficulty
    readonly x: number
    readonly y: number
    readonly w: number
    readonly h: number
    readonly tblId: number
    readonly hotkey: string
  }[]
}

/**
 * Single Player `char_select` `OK` / double-click gate (`D2Launch.dll` `0x6fa4dec0`):
 * the handler first resets the game difficulty to Normal (`mov byte [cfg+0x20c], 0` at `0x6fa4def0`), then
 * (`0x6fa4e0bf..0x6fa4e0e3`) opens the "SELECT DIFFICULTY" dialog when the character's progression is
 * `>= 5` (Expansion) / `>= 4` (Classic), i.e. Nightmare is unlocked. Otherwise the game starts in Normal.
 *
 * Returns `true` when the dialog was opened (the caller must NOT start the game yet).
 */
/**
 * Authentic 1.13c `D2Launch.dll` confirmation popup layout (`0x6fa63740..0x6fa637d0` delete,
 * `0x6fa63800..0x6fa63890` convert to expansion, `0x6fa63590..0x6fa63620` hardcore warning):
 * `PopUpOKCancel2.dc6` (`264x176`) at `(268, 174)` with two `96x32` `CancelButtonBlank.dc6`
 * buttons at `(281, 305)` (Cancel/No, `VK_ESCAPE`) and `(421, 305)` (Confirm/Yes, no `VK_RETURN`).
 */
export const CHAR_CONFIRM_DIALOG_113C = {
  frame: { x: 268, y: 174, w: 264, h: 176 },
  cancelButton: { x: 281, y: 305, w: 96, h: 32 },
  confirmButton: { x: 421, y: 305, w: 96, h: 32 },
} as const

/** Close any active front-end confirmation dialog and reset `deleteConfirmOpen`. */
export function closeConfirmDialog(state: BnetFlowState): void {
  state.confirmDialog = null
  state.deleteConfirmOpen = false
}

/**
 * Keep `state.confirmDialog` and `state.deleteConfirmOpen` strictly consistent with the current
 * stage and selected roster slot. Automatically resets if the stage changed, the selected slot
 * changed, or the target character is no longer eligible.
 */
export function syncConfirmDialogState(state: BnetFlowState): FrontendConfirmDialogState | null {
  const dialog = state.confirmDialog ?? null
  if (!dialog) {
    state.deleteConfirmOpen = false
    return null
  }
  if (dialog.kind === 'delete_character' || dialog.kind === 'convert_expansion') {
    if (state.stage !== 'char_select') {
      closeConfirmDialog(state)
      return null
    }
    const selected = state.roster[state.selectedSlotIndex]
    if (
      !selected ||
      selected.name !== dialog.targetName ||
      (dialog.kind === 'convert_expansion' && selected.isExpansion)
    ) {
      closeConfirmDialog(state)
      return null
    }
    state.deleteConfirmOpen = dialog.kind === 'delete_character'
    return dialog
  }
  if (
    state.stage !== 'char_create' ||
    !state.isHardcore ||
    !state.selectedClass ||
    state.charName.trim() !== dialog.targetName
  ) {
    closeConfirmDialog(state)
    return null
  }
  state.deleteConfirmOpen = false
  return dialog
}

/**
 * Open the 1.13c Delete Character confirmation dialog (`D2Launch.dll` `0x6fa4a410`) for the
 * currently selected character on `char_select`. Default focus is `'cancel'`.
 */
export function openDeleteCharacterConfirm(state: BnetFlowState): boolean {
  if (state.stage !== 'char_select' || state.popupModal !== null) return false
  const selected = state.roster[state.selectedSlotIndex]
  if (!selected) return false
  state.singlePlayerDifficultyDialogOpen = false
  state.activeInput = null
  state.confirmDialog = {
    kind: 'delete_character',
    targetName: selected.name,
    isHardcore: selected.isHardcore,
    focusedButton: 'cancel',
  }
  state.deleteConfirmOpen = true
  return true
}

/**
 * Open the 1.13c Convert to Expansion confirmation dialog (`D2Launch.dll` `0x6fa4a590`) for the
 * currently selected Classic character on `char_select`. Default focus is `'cancel'`.
 */
export function openConvertCharacterConfirm(state: BnetFlowState): boolean {
  if (state.stage !== 'char_select' || state.popupModal !== null) return false
  const selected = state.roster[state.selectedSlotIndex]
  if (!selected || selected.isExpansion) return false
  state.singlePlayerDifficultyDialogOpen = false
  state.activeInput = null
  state.confirmDialog = {
    kind: 'convert_expansion',
    targetName: selected.name,
    isHardcore: selected.isHardcore,
    focusedButton: 'cancel',
  }
  state.deleteConfirmOpen = false
  return true
}

/**
 * Open the 1.13c Hardcore character creation warning dialog (`D2Launch.dll` `0x6fa547a0`) on
 * `char_create` when `isHardcore` is checked. Default focus is `'cancel'`.
 */
export function openHardcoreCreateConfirm(state: BnetFlowState): boolean {
  if (state.stage !== 'char_create' || state.popupModal !== null) return false
  if (!state.isHardcore || !state.selectedClass) return false
  const trimmedName = state.charName.trim()
  if (!isValidCharacterName(trimmedName)) return false
  state.activeInput = null
  state.confirmDialog = {
    kind: 'hardcore_create',
    targetName: trimmedName,
    isHardcore: true,
    focusedButton: 'cancel',
  }
  state.deleteConfirmOpen = false
  return true
}

export function setConfirmDialogFocus(state: BnetFlowState, focus: FrontendConfirmFocus): void {
  const dialog = syncConfirmDialogState(state)
  if (!dialog) return
  dialog.focusedButton = focus
}

export function toggleConfirmDialogFocus(state: BnetFlowState): FrontendConfirmFocus | null {
  const dialog = syncConfirmDialogState(state)
  if (!dialog) return null
  dialog.focusedButton = dialog.focusedButton === 'cancel' ? 'confirm' : 'cancel'
  return dialog.focusedButton
}

export function openSinglePlayerDifficultyDialog(state: BnetFlowState): boolean {
  if (state.stage !== 'char_select' || state.playMode !== 'single') return false
  const selected = state.roster[state.selectedSlotIndex]
  if (!selected) return false
  closeConfirmDialog(state)
  state.difficulty = 'normal'
  if (!isDifficultyUnlocked(selected, 'nightmare')) {
    state.singlePlayerDifficultyDialogOpen = false
    return false
  }
  state.singlePlayerDifficultyDialogOpen = true
  state.activeInput = null
  return true
}

/** `VK_ESCAPE` handler of the dialog (`D2Launch.dll` `0x6fa53a00`): destroys the dialog controls only. */
export function closeSinglePlayerDifficultyDialog(state: BnetFlowState): void {
  state.singlePlayerDifficultyDialogOpen = false
}

/**
 * Dialog button handlers (`D2Launch.dll` `0x6fa4e240` / `0x6fa4e230` / `0x6fa4e220` -> `0x6fa4de20(0 | 1 | 2)`):
 * store the chosen difficulty (`[cfg+0x20c]`) and continue into the game. NORMAL and NIGHTMARE are always
 * enabled while the dialog is open; HELL is enabled only for progression `>= 10` (Expansion) / `>= 8`
 * (Classic) (`0x6fa4a849..0x6fa4a862`).
 *
 * Returns `true` when the difficulty was accepted (the caller then starts the game).
 */
export function chooseSinglePlayerDifficulty(state: BnetFlowState, difficulty: GameDifficulty): boolean {
  if (state.singlePlayerDifficultyDialogOpen !== true) return false
  if (state.stage !== 'char_select' || state.playMode !== 'single') return false
  const selected = state.roster[state.selectedSlotIndex]
  if (!selected || !isDifficultyUnlocked(selected, difficulty)) return false
  state.difficulty = difficulty
  state.singlePlayerDifficultyDialogOpen = false
  return true
}
