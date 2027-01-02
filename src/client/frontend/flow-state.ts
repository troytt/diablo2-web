/**
 * Thin public barrel for the Diablo II v1.13c front-end & Battle.net flow state machine.
 * Implementation lives under `./flow/`.
 */

export {
  agreeTermsOfUse,
  applyCreateAccountServerError,
  backspaceCreateAccountChar,
  cancelConnecting,
  cancelCreateAccount,
  cancelPleaseRead,
  clickBattleNetButton,
  clickSinglePlayerButton,
  completeBnetConnect,
  cycleCreateAccountFocus,
  disagreeTermsOfUse,
  dismissPopupModal,
  filterAccountName,
  isValidAccountChar,
  mapCreateAccountServerStatus,
  openPopupModal,
  openTermsOfUse,
  returnToLoginAfterSessionLoss,
  scrollTermsOfUse,
  setBnetConnectStage,
  submitBattleNetLogin,
  submitCreateAccountForm,
  typeCreateAccountChar,
  validateNewAccountInputs,
} from './flow/auth-flow.ts'
export {
  CAMPFIRE_ANIM_RATES,
  CAMPFIRE_CLASS_ORDER,
  CAMPFIRE_CLASS_SPECS,
  HERO_TN_ANIM_SPECS,
  HERO_TOKENS,
  getAnimImageLoopFrame,
  resetHeroAvatarAnims,
  stepFlowByDeltaMs,
  stepFlowFrame,
  stepFlowTick,
} from './flow/campfire-layout.ts'
export {
  createInitialFlowState,
  enterCharCreate,
  hoverCampfireClass,
  selectCampfireClass,
  submitCharacterCreate,
} from './flow/char-create-flow.ts'
export {
  CHAR_CONFIRM_DIALOG_113C,
  SINGLE_PLAYER_DIFFICULTY_DIALOG_113C,
  chooseSinglePlayerDifficulty,
  closeConfirmDialog,
  closeSinglePlayerDifficultyDialog,
  openConvertCharacterConfirm,
  openDeleteCharacterConfirm,
  openHardcoreCreateConfirm,
  openSinglePlayerDifficultyDialog,
  setConfirmDialogFocus,
  syncConfirmDialogState,
  toggleConfirmDialogFocus,
} from './flow/confirm-dialogs.ts'
export {
  appendIncomingLobbyChatMessage,
  applyRealmGamesToFlowState,
  canSubmitCreateGame,
  canSubmitJoinGame,
  formatJoinGameDetailLines,
  getRecentRealmGameNames,
  isRealmGameInfoOpen,
  isRealmGameStatusCompatibleWithCharacter,
  recordRecentRealmGameName,
  removeRecentRealmGameName,
  resetLobbyGameFormState,
  submitCreateGame,
  toggleChatGem,
} from './flow/lobby-games-flow.ts'
export {
  CANONICAL_FRONTEND_STRINGS_CHI,
  resolveStringByTblId,
} from './flow/localization.ts'
export {
  applyOnlineCharactersToFlowState,
  charSummaryToRosterCharacter,
  confirmCharacterSelect,
  ensureCharSelectSlotVisible,
  getCharSelectMaxScrollStep,
  scrollCharSelectRoster,
  selectCharSelectSlot,
} from './flow/roster-flow.ts'
export {
  canAcceptCharNameChar,
  getCharacterMaxDifficulty,
  isDifficultyUnlocked,
  isValidCharacterName,
} from './flow/shared.ts'
export {
  DISCONNECT_ERROR_FRAMES_113C,
  FRONTEND_MAX_CATCHUP_TICKS,
  FRONTEND_TICK_MS,
  JOIN_GAME_LIST_REFRESH_INTERVAL_MS,
  type ActiveInputField,
  type BnetFlowState,
  type LobbyJoinGameInfo,
} from './flow/types.ts'
export {
  parseMcpAvatarStatstring,
} from './statstring-avatar.ts'
