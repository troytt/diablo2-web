/** Battle.net connection, login, terms of use, account creation, popup modal, and session loss transitions. */

import { resetHeroAvatarAnims } from './campfire-layout.ts'
import { enterCharCreate } from './char-create-flow.ts'
import { closeConfirmDialog } from './confirm-dialogs.ts'
import { resolveStringByTblId } from './localization.ts'
import {
  BNCS_CONNECT_STAGE_TBL_IDS,
  type AccountValidationResult,
  type BnetConnectStageIndex,
  type BnetFlowStage,
  type BnetFlowState,
  type PopupModalState,
} from './types.ts'

const FORBIDDEN_ACCOUNT_CHARS = new Set(['"', '#', '%', '*', ',', '/', '<', '>', '?', '\\'])

/**
 * Character filter for Battle.net account name (`D2Launch.dll` @ `0x6fa52630`).
 * Rejects control characters & space (`<= 0x20`), DEL and non-ASCII (`>= 0x7f`),
 * and the 10 forbidden characters: `" # % * , / < > ? \`.
 */
export function isValidAccountChar(ch: string): boolean {
  if (ch.length !== 1) return false
  const code = ch.charCodeAt(0)
  if (code <= 0x20 || code >= 0x7f) return false
  return !FORBIDDEN_ACCOUNT_CHARS.has(ch)
}

/**
 * Filter an arbitrary string down to valid Battle.net account name characters (max 15 chars).
 */
export function filterAccountName(input: string): string {
  let out = ''
  for (let i = 0; i < input.length && out.length < 15; i++) {
    const ch = input[i]!
    if (isValidAccountChar(ch)) {
      out += ch
    }
  }
  return out
}

/**
 * Client-side validation for Create New Account (`D2Launch.dll` @ `0x6fa59880`).
 * Evaluated in the exact binary check order (`5216` -> `5217` -> `5218` -> `5219` -> `5220`).
 */
export function validateNewAccountInputs(
  state: Pick<BnetFlowState, 'accountName' | 'accountPassword' | 'accountVerifyPassword'>,
  strings?: Readonly<Record<string, unknown>>,
): AccountValidationResult {
  if (state.accountName.length < 2) {
    return {
      valid: false,
      tblId: 5216,
      message: resolveStringByTblId(strings, 5216, 'errAccountTooShort'),
    }
  }
  if (state.accountName.length > 15) {
    return {
      valid: false,
      tblId: 5217,
      message: resolveStringByTblId(strings, 5217, 'errAccountTooLong'),
    }
  }
  if (state.accountPassword.toLowerCase() !== state.accountVerifyPassword.toLowerCase()) {
    return {
      valid: false,
      tblId: 5218,
      message: resolveStringByTblId(strings, 5218, 'errPasswordMismatch'),
    }
  }
  if (state.accountPassword.length < 2) {
    return {
      valid: false,
      tblId: 5219,
      message: resolveStringByTblId(strings, 5219, 'errPasswordTooShort'),
    }
  }
  if (state.accountPassword.length > 15) {
    return {
      valid: false,
      tblId: 5220,
      message: resolveStringByTblId(strings, 5220, 'errPasswordTooLong'),
    }
  }
  return { valid: true }
}

/**
 * Open the modal popup overlay (`PopUpOkCancel2.dc6`) on top of `returnScreen`.
 */
export function openPopupModal(
  state: BnetFlowState,
  message: string,
  returnScreen: BnetFlowStage = state.stage,
  title?: string,
  tblId?: number,
): BnetFlowState {
  const modal: PopupModalState = {
    ...(title ? { title } : {}),
    ...(tblId !== undefined ? { tblId, strId: tblId } : {}),
    message,
    body: message,
    returnScreen,
  }
  state.popupModal = modal
  state.popup = modal
  closeConfirmDialog(state)
  return state
}

/**
 * Dismiss the active modal popup overlay and restore `returnScreen`.
 * Also clears residual per-stage error fields (`loginError`, `charCreateError`,
 * `createGameError`, `lastError`) so the dismissed message does not remain rendered
 * as inline text behind or after the modal closes.
 */
export function dismissPopupModal(state: BnetFlowState): BnetFlowState {
  if (state.popupModal) {
    state.stage = state.popupModal.returnScreen
    state.popupModal = null
    state.popup = null
    state.loginError = null
    state.charCreateError = null
    state.createGameError = null
    state.lastError = null
  }
  return state
}

/**
 * Transition `bnet_login` -> `bnet_terms_of_use` (`0x6fa59d00`).
 */
export function openTermsOfUse(state: BnetFlowState): BnetFlowState {
  state.stage = 'bnet_terms_of_use'
  state.stageTicks = 0
  state.termsScrollLine = 0
  state.termsScrollOffset = 0
  state.popupModal = null
  state.popup = null
  closeConfirmDialog(state)
  state.singlePlayerDifficultyDialogOpen = false
  state.loginError = null
  state.activeInput = null
  return state
}

/**
 * Scroll the Terms of Use agreement text by `deltaLines`, clamped to `[0, maxScrollLine]`.
 */
export function scrollTermsOfUse(
  state: BnetFlowState,
  deltaLines: number,
  maxScrollLine = 100,
): BnetFlowState {
  if (state.stage !== 'bnet_terms_of_use' || state.popupModal !== null) return state
  const clampedMax = Math.max(0, maxScrollLine)
  const next = Math.max(0, Math.min(clampedMax, state.termsScrollLine + deltaLines))
  state.termsScrollLine = next
  state.termsScrollOffset = next
  return state
}

/**
 * Click `AGREE` on `bnet_terms_of_use` -> enters `bnet_create_account` (`0x6fa58ad0`).
 */
export function agreeTermsOfUse(state: BnetFlowState): BnetFlowState {
  state.stage = 'bnet_create_account'
  state.stageTicks = 0
  state.accountPassword = ''
  state.accountVerifyPassword = ''
  state.popupModal = null
  state.popup = null
  closeConfirmDialog(state)
  state.singlePlayerDifficultyDialogOpen = false
  state.loginError = null
  state.activeInput = 'accountName'
  return state
}

/**
 * Click `DISAGREE` on `bnet_terms_of_use`, `EXIT` on `bnet_create_account`, or `CANCEL` on `bnet_please_read`
 * -> returns to `bnet_login`.
 */
function returnToBnetLogin(state: BnetFlowState): BnetFlowState {
  state.stage = 'bnet_login'
  state.stageTicks = 0
  state.popupModal = null
  state.popup = null
  closeConfirmDialog(state)
  state.singlePlayerDifficultyDialogOpen = false
  state.loginError = null
  state.activeInput = state.accountName ? 'accountPassword' : 'accountName'
  return state
}

export const disagreeTermsOfUse = returnToBnetLogin

export const cancelCreateAccount = returnToBnetLogin

export const cancelPleaseRead = returnToBnetLogin

/**
 * Cycle keyboard focus across the 3 edit boxes on `bnet_create_account`:
 * `accountName` -> `accountPassword` -> `accountVerifyPassword` -> `accountName`.
 */
export function cycleCreateAccountFocus(state: BnetFlowState, reverse = false): BnetFlowState {
  if (state.popupModal !== null) return state
  if (reverse) {
    if (state.activeInput === 'accountName' || state.activeInput === 'bnet_account') {
      state.activeInput = 'accountVerifyPassword'
    } else if (
      state.activeInput === 'accountVerifyPassword' ||
      state.activeInput === 'bnet_verify_password'
    ) {
      state.activeInput = 'accountPassword'
    } else {
      state.activeInput = 'accountName'
    }
    return state
  }
  if (state.activeInput === 'accountName' || state.activeInput === 'bnet_account') {
    state.activeInput = 'accountPassword'
  } else if (state.activeInput === 'accountPassword' || state.activeInput === 'bnet_password') {
    state.activeInput = 'accountVerifyPassword'
  } else {
    state.activeInput = 'accountName'
  }
  return state
}

/**
 * Append a single character to the focused field on `bnet_create_account`,
 * enforcing `isValidAccountChar` (`0x6fa52630`) on `accountName` and max 15 characters on all 3 fields.
 */
export function typeCreateAccountChar(state: BnetFlowState, ch: string): BnetFlowState {
  if (state.stage !== 'bnet_create_account' || state.popupModal !== null || ch.length !== 1) {
    return state
  }
  const f = state.activeInput
  if (f === 'accountName' || f === 'bnet_account') {
    if (state.accountName.length < 15 && isValidAccountChar(ch)) {
      state.accountName += ch
    }
  } else if (f === 'accountPassword' || f === 'bnet_password') {
    const code = ch.charCodeAt(0)
    if (code >= 0x20 && code <= 0x7e && state.accountPassword.length < 15) {
      state.accountPassword += ch
    }
  } else if (f === 'accountVerifyPassword' || f === 'bnet_verify_password') {
    const code = ch.charCodeAt(0)
    if (code >= 0x20 && code <= 0x7e && state.accountVerifyPassword.length < 15) {
      state.accountVerifyPassword += ch
    }
  }
  return state
}

/**
 * Remove the last character from the focused field on `bnet_create_account`.
 */
export function backspaceCreateAccountChar(state: BnetFlowState): BnetFlowState {
  if (state.stage !== 'bnet_create_account' || state.popupModal !== null) {
    return state
  }
  const f = state.activeInput
  if (f === 'accountName' || f === 'bnet_account') {
    state.accountName = state.accountName.slice(0, -1)
  } else if (f === 'accountPassword' || f === 'bnet_password') {
    state.accountPassword = state.accountPassword.slice(0, -1)
  } else if (f === 'accountVerifyPassword' || f === 'bnet_verify_password') {
    state.accountVerifyPassword = state.accountVerifyPassword.slice(0, -1)
  }
  return state
}

/**
 * Click `OK` or press `Enter` on `bnet_create_account` (`0x6fa59880`):
 * Validates all 3 fields; if invalid, opens the modal error popup; if valid, transitions to `bnet_please_read`.
 */
export function submitCreateAccountForm(
  state: BnetFlowState,
  strings?: Readonly<Record<string, unknown>>,
): boolean {
  if (state.stage !== 'bnet_create_account' || state.popupModal !== null) return false
  const check = validateNewAccountInputs(state, strings)
  if (!check.valid) {
    openPopupModal(state, check.message, 'bnet_create_account', undefined, check.tblId)
    return false
  }
  state.popupModal = null
  state.popup = null
  state.stage = 'bnet_please_read'
  state.stageTicks = 0
  state.activeInput = null
  return true
}

/**
 * Map server `SID_CREATEACCOUNT2` status code (`0x01..0x08`) to canonical `.tbl` string ID and message
 * (`D2Launch.dll` @ `0x6fa58e40`).
 */
export function mapCreateAccountServerStatus(
  status: number,
  strings?: Readonly<Record<string, unknown>>,
): {
  readonly tblId: 5231 | 5232 | 5233 | 5234 | 5235 | 5236 | 5237 | 5239
  readonly titleTblId: 5249
  readonly title: string
  readonly message: string
} {
  const title = resolveStringByTblId(strings, 5249, 'unableToCreateAccount')
  switch (status) {
    case 0x02:
      return {
        tblId: 5232,
        titleTblId: 5249,
        title,
        message: resolveStringByTblId(strings, 5232, 'errAccountInvalidChars'),
      }
    case 0x03:
      return {
        tblId: 5233,
        titleTblId: 5249,
        title,
        message: resolveStringByTblId(strings, 5233, 'errAccountBannedWord'),
      }
    case 0x04:
      return {
        tblId: 5239,
        titleTblId: 5249,
        title,
        message: resolveStringByTblId(strings, 5239, 'errAccountAlreadyExists'),
      }
    case 0x05:
      return {
        tblId: 5234,
        titleTblId: 5249,
        title,
        message: resolveStringByTblId(strings, 5234, 'errAccountStillProcessing'),
      }
    case 0x06:
      return {
        tblId: 5235,
        titleTblId: 5249,
        title,
        message: resolveStringByTblId(strings, 5235, 'errAccountNotEnoughAlphanum'),
      }
    case 0x07:
      return {
        tblId: 5236,
        titleTblId: 5249,
        title,
        message: resolveStringByTblId(strings, 5236, 'errAccountAdjacentPunct'),
      }
    case 0x08:
      return {
        tblId: 5237,
        titleTblId: 5249,
        title,
        message: resolveStringByTblId(strings, 5237, 'errAccountTooManyPunct'),
      }
    default:
      return {
        tblId: 5231,
        titleTblId: 5249,
        title,
        message: resolveStringByTblId(strings, 5231, 'errAccountDisallowed'),
      }
  }
}

/**
 * Apply a server-side `SID_CREATEACCOUNT2` rejection to `BnetFlowState` (`0x6fa58e40`):
 * Returns to `bnet_create_account`, preserves `accountName`, clears password fields,
 * and opens the `"Unable to Create Account"` (`5249`) modal popup.
 */
export function applyCreateAccountServerError(
  state: BnetFlowState,
  status: number,
  strings?: Readonly<Record<string, unknown>>,
): BnetFlowState {
  const mapped = mapCreateAccountServerStatus(status, strings)
  state.stage = 'bnet_create_account'
  state.stageTicks = 0
  state.accountPassword = ''
  state.accountVerifyPassword = ''
  state.activeInput = 'accountName'
  openPopupModal(state, mapped.message, 'bnet_create_account', mapped.title, mapped.tblId)
  return state
}

const BNCS_STAGE_FALLBACK_KEYS: Readonly<Record<BnetConnectStageIndex, string>> = {
  0: 'connectingToBattleNet',
  1: 'queryingGateway',
  2: 'connectingToFastest',
  3: 'accessingAccount',
  4: 'checkingVersions',
  5: 'verifyingCdKey',
  6: 'gettingPlayerProfile',
}

/**
 * Update the BNCS connection stage (`0..6` -> `.tbl` `5171..5177`, `D2Launch.dll` @ `0x6fa6158c`).
 */
export function setBnetConnectStage(
  state: BnetFlowState,
  stageIndex: BnetConnectStageIndex,
  strings?: Readonly<Record<string, unknown>>,
): string {
  state.bnetConnectStage = stageIndex
  const tblId = BNCS_CONNECT_STAGE_TBL_IDS[stageIndex]
  const text = resolveStringByTblId(strings, tblId, BNCS_STAGE_FALLBACK_KEYS[stageIndex])
  state.statusText = text
  return text
}

/**
 * Resolve the current BNCS connection stage status text (`5171..5177`, `0x6fa6158c`).
 */
export function resolveBnetConnectStageText(
  state: Pick<BnetFlowState, 'bnetConnectStage' | 'statusText'>,
  strings?: Readonly<Record<string, unknown>>,
): string {
  const idx: BnetConnectStageIndex = state.bnetConnectStage ?? 0
  const tblId = BNCS_CONNECT_STAGE_TBL_IDS[idx]
  return resolveStringByTblId(strings, tblId, BNCS_STAGE_FALLBACK_KEYS[idx])
}

/**
 * Transition from `bnet_connecting` to `bnet_login` once BNCS handshake completes (`stage 3` / `.tbl` `5174`).
 */
export function completeBnetConnect(
  state: BnetFlowState,
  strings?: Readonly<Record<string, unknown>>,
): void {
  setBnetConnectStage(state, 3, strings)
  state.stage = 'bnet_login'
  state.stageTicks = 0
  state.activeInput = state.accountName ? 'accountPassword' : 'accountName'
}

/**
 * Click `SINGLE PLAYER` on Stage 1 Main Menu -> enters `char_select` (if characters exist)
 * or `char_create` (if roster is empty) in Single Player mode (`playMode = 'single'`).
 */
export function clickSinglePlayerButton(state: BnetFlowState): void {
  if (state.stage !== 'main_menu') return
  state.playMode = 'single'
  state.onlineConnected = false
  state.popupModal = null
  state.popup = null
  closeConfirmDialog(state)
  state.singlePlayerDifficultyDialogOpen = false
  state.loginError = null
  state.lastError = null
  state.stageTicks = 0
  if (state.roster.length === 0) {
    enterCharCreate(state)
  } else {
    state.stage = 'char_select'
    state.selectedSlotIndex = 0
    state.charSelectScrollOffset = 0
    state.activeInput = null
    resetHeroAvatarAnims(state)
  }
}

/**
 * Click `BATTLE.NET` on Stage 1 Main Menu -> enters `bnet_connecting` at stage 0 (`.tbl` `5171`).
 */
export function clickBattleNetButton(
  state: BnetFlowState,
  strings?: Readonly<Record<string, unknown>>,
): void {
  if (state.stage !== 'main_menu') return
  state.playMode = 'bnet'
  state.stage = 'bnet_connecting'
  state.stageTicks = 0
  state.activeInput = null
  setBnetConnectStage(state, 0, strings)
}

/**
 * Cancel connecting modal -> returns to `main_menu`.
 */
export function cancelConnecting(state: BnetFlowState): void {
  if (state.stage !== 'bnet_connecting') return
  state.stage = 'main_menu'
  state.stageTicks = 0
}

/**
 * Submit Battle.net Login:
 * Requires non-empty `accountName`. If the user's character roster is empty, transitions
 * to Stage 3 (`char_create`); otherwise transitions to Stage 4 (`char_select`).
 */
export function submitBattleNetLogin(state: BnetFlowState): boolean {
  if (state.stage !== 'bnet_login') return false
  if (!state.accountName.trim()) {
    return false
  }
  state.loginError = null
  state.stageTicks = 0
  if (state.roster.length === 0) {
    enterCharCreate(state)
  } else {
    state.stage = 'char_select'
    state.selectedSlotIndex = 0
    state.charSelectScrollOffset = 0
    state.activeInput = null
    resetHeroAvatarAnims(state)
  }
  return true
}

/**
 * Battle.net session loss on any pre-game or in-game screen: return to the Battle.net login screen
 * with the reason shown (1.13c D2Launch tears the realm/BNCS connections down and re-shows the
 * login panel with the connection-lost message). Everything that belonged to the lost session
 * (roster, game list, pending errors) is dropped; the typed account name/password stay so the user
 * can log in again explicitly — nothing reconnects on its own.
 */
export function returnToLoginAfterSessionLoss(state: BnetFlowState, reason: string): void {
  state.stage = 'bnet_login'
  state.stageTicks = 0
  state.tickAccumulatorMs = 0
  state.lastFrameTimeMs = null
  state.onlineConnected = false
  state.popupModal = null
  state.popup = null
  state.loginError = reason
  state.lastError = reason
  state.statusText = ''
  state.roster = []
  state.selectedSlotIndex = 0
  state.charSelectScrollOffset = 0
  closeConfirmDialog(state)
  state.singlePlayerDifficultyDialogOpen = false
  state.charCreateError = null
  state.createGameError = null
  state.realmGames = []
  state.selectedGameName = ''
  state.selectedGameInfo = null
  state.joinGameListScroll = 0
  state.joinGameDetailsScroll = 0
  state.doorFrame = 0
  state.sceneReady = false
  state.endGame = null
  state.disconnectError = null
  state.activeInput = 'accountPassword'
  resetHeroAvatarAnims(state)
}
