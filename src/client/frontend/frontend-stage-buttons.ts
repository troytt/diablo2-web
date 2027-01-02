/** Per-stage interactive button layouts and lobby/account action dispatchers. */

import {
  agreeTermsOfUse,
  cancelConnecting,
  cancelCreateAccount,
  cancelPleaseRead,
  clickBattleNetButton,
  clickSinglePlayerButton,
  disagreeTermsOfUse,
  dismissPopupModal,
  openTermsOfUse,
  submitBattleNetLogin,
  submitCreateAccountForm,
} from './flow/auth-flow.ts'
import { resetHeroAvatarAnims } from './flow/campfire-layout.ts'
import { enterCharCreate } from './flow/char-create-flow.ts'
import {
  closeConfirmDialog,
  openConvertCharacterConfirm,
  openDeleteCharacterConfirm,
} from './flow/confirm-dialogs.ts'
import {
  canSubmitCreateGame,
  canSubmitJoinGame,
  recordRecentRealmGameName,
  submitCreateGame,
} from './flow/lobby-games-flow.ts'
import { isChiFrontendActive } from './flow/localization.ts'
import { isDifficultyUnlocked, isValidCharacterName } from './flow/shared.ts'
import { LOBBY_CHAT_MAX_ENTRIES } from './flow/types.ts'
import type { FrontendRendererContext, UiButtonDef } from './frontend-context.ts'
import {
  confirmCharSelect,
  getActiveConfirmDialog,
  getConfirmDialogButtons,
  getSinglePlayerDifficultyButtons,
  isSinglePlayerDifficultyDialogOpen,
  submitCharCreateFromUi,
} from './frontend-dialogs.ts'
import { LOBBY_CHAT_HISTORY_MAX_ENTRIES, LOBBY_CHAT_INPUT_MAX_CHARS } from '../../common/chat/chat-113c.ts'

/**
 * Return the list of interactive buttons for the current stage (or only the modal popup OK button when `popupModal` is open).
 */
export function getActiveButtons(renderer: FrontendRendererContext): UiButtonDef[] {
  if (!renderer.manifest) return []

  if (renderer.state.popupModal !== null) {
    return [
      {
        id: 'popup_ok',
        x: 351,
        y: 305,
        w: 96,
        h: 32,
        sprite: 'btn-popup-small.png',
        label: renderer.requireStr(5102, 'ok'),
        onClick: () => {
          dismissPopupModal(renderer.state)
        },
      },
    ]
  }

  const confirmDialog = getActiveConfirmDialog(renderer)
  if (confirmDialog !== null) {
    return getConfirmDialogButtons(renderer, confirmDialog)
  }

  if (isSinglePlayerDifficultyDialogOpen(renderer)) {
    return getSinglePlayerDifficultyButtons(renderer)
  }

  return getStageButtons(renderer)
}

export function getStageButtons(renderer: FrontendRendererContext): UiButtonDef[] {
  if (!renderer.manifest) return []
  const s = renderer.getLocalizedStrings()

  switch (renderer.state.stage) {
    case 'main_menu': {
      // Exact Expansion Main Menu coordinates from D2Launch.dll (0x6fa61190..0x6fa612d0)
      // Single Player is enabled by default via server/deployment configuration (`singlePlayerEnabled === true`)
      // and is only active when also wired to `onSinglePlayer`; an explicit false disables it.
      const singlePlayerActive =
        Boolean(renderer.state.singlePlayerEnabled) &&
        Boolean(renderer.asyncHandlers?.onSinglePlayer)
      const buttons: UiButtonDef[] = [
        {
          id: 'single_player',
          x: 264,
          y: 289,
          w: 272,
          h: 35,
          sprite: 'btn-wide.png',
          label: renderer.requireStr(5106, 'singlePlayer'),
          disabled: !singlePlayerActive,
          onClick: () => {
            if (!singlePlayerActive) return
            clickSinglePlayerButton(renderer.state)
            if (renderer.asyncHandlers?.onSinglePlayer) {
              void renderer.asyncHandlers.onSinglePlayer(renderer.state)
            }
          },
        },
        {
          id: 'battle_net',
          x: 264,
          y: 331,
          w: 272,
          h: 35,
          sprite: 'btn-wide.png',
          label: renderer.requireStr(5104, 'battleNet'),
          onClick: () => {
            clickBattleNetButton(
              renderer.state,
              s,
            )
            if (renderer.asyncHandlers?.onConnect) {
              void renderer.asyncHandlers.onConnect(renderer.state)
            }
          },
        },
      ]
      if (renderer.state.gateway.trim().length > 0) {
        buttons.push({
          id: 'gateway',
          x: 264,
          y: 366,
          w: 272,
          h: 25,
          sprite: 'btn-wide02.png',
          label: `${renderer.requireStr(5165, 'gatewayPrefix')}${renderer.state.gateway.toUpperCase()}`,
          onClick: () => {},
        })
      }
      buttons.push(
        {
          id: 'other_multiplayer',
          x: 264,
          y: 398,
          w: 272,
          h: 35,
          sprite: 'btn-wide.png',
          label: renderer.requireStr(5107, 'otherMultiplayer'),
          disabled: true,
          onClick: () => {},
        },
        {
          id: 'credits',
          x: 264,
          y: 503,
          w: 135,
          h: 25,
          sprite: 'btn-short.png',
          label: renderer.requireStr(5109, 'credits'),
          onClick: () => {},
        },
        {
          id: 'cinematics',
          x: 402,
          y: 503,
          w: 135,
          h: 25,
          sprite: 'btn-short.png',
          label: renderer.requireStr(5108, 'cinematics'),
          onClick: () => {},
        },
        {
          id: 'exit_d2',
          x: 264,
          y: 533,
          w: 272,
          h: 35,
          sprite: 'btn-3wide.png',
          label: renderer.requireStr(5110, 'exitDiablo2'),
          onClick: () => {},
        },
      )
      return buttons
    }

    case 'bnet_connecting':
      return [
        {
          id: 'cancel_connecting',
          x: 336,
          y: 367,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5103, 'cancel'),
          onClick: () => {
            cancelConnecting(renderer.state)
          },
        },
      ]

    case 'bnet_login':
      return [
        {
          id: 'bnet_login_btn',
          x: 264,
          y: 424,
          w: 272,
          h: 35,
          sprite: 'btn-wide.png',
          label: renderer.requireStr(5208, 'logIn'),
          onClick: () => {
            if (renderer.asyncHandlers?.onLogin) {
              void renderer.asyncHandlers.onLogin(renderer.state, false)
            } else {
              submitBattleNetLogin(renderer.state)
            }
          },
        },
        {
          id: 'bnet_account_settings',
          x: 264,
          y: 466,
          w: 272,
          h: 35,
          sprite: 'btn-wide.png',
          label: renderer.requireStr(5209, 'accountSettings'),
          onClick: () => {},
        },
        {
          id: 'bnet_create_account',
          x: 264,
          y: 508,
          w: 272,
          h: 35,
          sprite: 'btn-wide.png',
          label: renderer.requireStr(5210, 'createNewAccount'),
          onClick: () => {
            openTermsOfUse(renderer.state)
          },
        },
        {
          id: 'bnet_login_cancel',
          x: 33,
          y: 538,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5103, 'cancel'),
          onClick: () => {
            renderer.state.stage = 'main_menu'
            renderer.state.stageTicks = 0
            renderer.setActiveInput(null, false)
          },
        },
      ]

    case 'bnet_terms_of_use':
      return [
        {
          id: 'tou_disagree',
          x: 133,
          y: 478,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5182, 'disagree'),
          onClick: () => {
            disagreeTermsOfUse(renderer.state)
            renderer.setActiveInput(renderer.state.activeInput, false)
          },
        },
        {
          id: 'tou_agree',
          x: 525,
          y: 478,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5181, 'agree'),
          onClick: () => {
            agreeTermsOfUse(renderer.state)
            renderer.setActiveInput(renderer.state.activeInput, false)
          },
        },
      ]

    case 'bnet_create_account':
      return [
        {
          id: 'create_account_exit',
          x: 33,
          y: 537,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5101, 'exit'),
          onClick: () => {
            cancelCreateAccount(renderer.state)
            renderer.setActiveInput(renderer.state.activeInput, false)
          },
        },
        {
          id: 'create_account_ok',
          x: 627,
          y: 537,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5102, 'ok'),
          onClick: () => {
            submitCreateAccountForm(renderer.state, s)
            renderer.setActiveInput(renderer.state.activeInput, false)
          },
        },
      ]

    case 'bnet_please_read':
      return [
        {
          id: 'please_read_cancel',
          x: 133,
          y: 478,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5103, 'cancel'),
          onClick: () => {
            cancelPleaseRead(renderer.state)
            renderer.setActiveInput(renderer.state.activeInput, false)
          },
        },
        {
          id: 'please_read_ok',
          x: 525,
          y: 478,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5102, 'ok'),
          onClick: () => {
            confirmPleaseRead(renderer)
          },
        },
      ]

    case 'char_create': {
      const buttons: UiButtonDef[] = [
        {
          id: 'char_create_exit',
          x: 33,
          y: 538,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5101, 'exit'),
          onClick: () => {
            if (renderer.state.roster.length > 0) {
              renderer.state.stage = 'char_select'
              renderer.state.stageTicks = 0
              renderer.setActiveInput(null, false)
              resetHeroAvatarAnims(renderer.state)
            } else if (renderer.state.playMode === 'single') {
              renderer.state.stage = 'main_menu'
              renderer.state.stageTicks = 0
              renderer.setActiveInput(null, false)
            } else {
              renderer.state.stage = 'bnet_login'
              renderer.state.stageTicks = 0
              renderer.setActiveInput('accountName', false)
            }
            renderer.asyncHandlers?.onFrontendStageChange?.(renderer.state)
          },
        },
        {
          id: 'char_create_ok',
          x: 639,
          y: 538,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5102, 'ok'),
          disabled: !renderer.state.selectedClass || !isValidCharacterName(renderer.state.charName),
          onClick: () => {
            submitCharCreateFromUi(renderer)
          },
        },
      ]
      if (
        renderer.state.playMode === 'single' &&
        renderer.state.singlePlayerEnabled === true &&
        renderer.asyncHandlers?.onOpenSinglePlayerSaveManager
      ) {
        buttons.push({
          id: 'char_create_import_d2s',
          x: 639,
          y: 496,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: isChiFrontendActive() ? '匯入存檔' : 'IMPORT .D2S',
          onClick: () => {
            void renderer.asyncHandlers?.onOpenSinglePlayerSaveManager?.(renderer.state)
          },
        })
      }
      return buttons
    }

    case 'char_select': {
      const hasChars = renderer.state.roster.length > 0
      const selectedChar = renderer.state.roster[renderer.state.selectedSlotIndex]
      const buttons: UiButtonDef[] = [
        {
          id: 'char_select_create_new',
          x: 33,
          y: 468,
          w: 168,
          h: 60,
          sprite: 'btn-tall.png',
          label: renderer.requireStr(5273, 'createNewCharacter'),
          onClick: () => {
            enterCharCreate(renderer.state)
            renderer.setActiveInput(null, false)
            renderer.asyncHandlers?.onFrontendStageChange?.(renderer.state)
          },
        },
        {
          id: 'char_select_convert_exp',
          x: 233,
          y: 468,
          w: 168,
          h: 60,
          sprite: 'btn-tall.png',
          label: renderer.requireStr(22729, 'convertToExpansion'),
          disabled: !selectedChar || selectedChar.isExpansion,
          onClick: () => {
            if (selectedChar && !selectedChar.isExpansion) {
              openConvertCharacterConfirm(renderer.state)
            }
          },
        },
        {
          id: 'char_select_delete',
          x: 433,
          y: 468,
          w: 168,
          h: 60,
          sprite: 'btn-tall.png',
          label: renderer.requireStr(5274, 'deleteCharacter'),
          disabled: !selectedChar,
          onClick: () => {
            if (selectedChar) {
              openDeleteCharacterConfirm(renderer.state)
            }
          },
        },
        {
          id: 'char_select_exit',
          x: 33,
          y: 538,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5101, 'exit'),
          onClick: () => {
            closeConfirmDialog(renderer.state)
            renderer.state.singlePlayerDifficultyDialogOpen = false
            renderer.state.stage = 'main_menu'
            renderer.state.stageTicks = 0
            renderer.setActiveInput(null, false)
            renderer.asyncHandlers?.onFrontendStageChange?.(renderer.state)
          },
        },
        {
          id: 'char_select_ok',
          x: 639,
          y: 538,
          w: 128,
          h: 35,
          sprite: 'btn-medium.png',
          label: renderer.requireStr(5102, 'ok'),
          disabled: !hasChars,
          onClick: () => {
            confirmCharSelect(renderer)
          },
        },
      ]
      if (renderer.state.playMode === 'single' && renderer.state.singlePlayerEnabled === true) {
        if (renderer.asyncHandlers?.onEditSinglePlayerCharacter) {
          buttons.push({
            id: 'char_select_edit_d2s',
            x: 639,
            y: 416,
            w: 128,
            h: 35,
            sprite: 'btn-medium.png',
            label: isChiFrontendActive() ? '修改人物' : 'EDIT HERO',
            disabled: !selectedChar,
            onClick: () => {
              if (selectedChar) {
                void renderer.asyncHandlers?.onEditSinglePlayerCharacter?.(
                  renderer.state,
                  selectedChar.name,
                )
              }
            },
          })
        }
        if (renderer.asyncHandlers?.onOpenSinglePlayerSaveManager) {
          buttons.push({
            id: 'char_select_import_d2s',
            x: 639,
            y: 456,
            w: 128,
            h: 35,
            sprite: 'btn-medium.png',
            label: isChiFrontendActive() ? '匯入存檔' : 'IMPORT .D2S',
            onClick: () => {
              void renderer.asyncHandlers?.onOpenSinglePlayerSaveManager?.(renderer.state)
            },
          })
        }
        if (renderer.asyncHandlers?.onExportSinglePlayerCharacter) {
          buttons.push({
            id: 'char_select_export_d2s',
            x: 639,
            y: 496,
            w: 128,
            h: 35,
            sprite: 'btn-medium.png',
            label: isChiFrontendActive() ? '匯出存檔' : 'EXPORT .D2S',
            disabled: !selectedChar,
            onClick: () => {
              if (selectedChar) {
                void renderer.asyncHandlers?.onExportSinglePlayerCharacter?.(
                  renderer.state,
                  selectedChar.name,
                )
              }
            },
          })
        }
      }
      return buttons
    }

    case 'bnet_lobby': {
      const L = s.lobby
      return [
        // Left chat utility buttons (`chatleftbuttons.dc6` 78x20 at y=450 & y=470 per D2Multi.dll 0x6f9e9d28..0x6f9e9e20)
        {
          id: 'lobby_send',
          x: 27,
          y: 450,
          w: 78,
          h: 20,
          sprite: 'btn-chatleft.png',
          label: L.send,
          onClick: () => {
            sendChatMessage(renderer)
          },
        },
        {
          id: 'lobby_whisper',
          x: 107,
          y: 450,
          w: 78,
          h: 20,
          sprite: 'btn-chatleft.png',
          label: L.whisper,
          onClick: () => {
            triggerLobbyChatPrefixAction(renderer, '/w', { requiresTwoArgs: true })
          },
        },
        {
          id: 'lobby_help',
          x: 187,
          y: 450,
          w: 78,
          h: 20,
          sprite: 'btn-chatleft.png',
          label: L.help,
          onClick: () => {
            sendExplicitLobbyChatCommand(renderer, '/help')
          },
        },
        {
          id: 'lobby_squelch',
          x: 27,
          y: 470,
          w: 78,
          h: 20,
          sprite: 'btn-chatleft.png',
          label: L.squelch,
          onClick: () => {
            triggerLobbyChatPrefixAction(renderer, '/squelch', { requiresTwoArgs: false })
          },
        },
        {
          id: 'lobby_unsquelch',
          x: 107,
          y: 470,
          w: 78,
          h: 20,
          sprite: 'btn-chatleft.png',
          label: L.unsquelch,
          onClick: () => {
            triggerLobbyChatPrefixAction(renderer, '/unsquelch', { requiresTwoArgs: false })
          },
        },
        {
          id: 'lobby_emote',
          x: 187,
          y: 470,
          w: 78,
          h: 20,
          sprite: 'btn-chatleft.png',
          label: L.emote,
          onClick: () => {
            triggerLobbyChatPrefixAction(renderer, '/me', { requiresTwoArgs: false })
          },
        },
        // Right Game Command Bar (D2Multi.dll 0x6f9e9e50..0x6f9e9f10)
        {
          id: 'lobby_tab_create',
          x: 533,
          y: 449,
          w: 119,
          h: 20,
          sprite: 'btn-chatrighttop.png',
          label: L.create,
          onClick: () => {
            if (renderer.state.lobbySubPanel !== 'create') {
              renderer.state.gameName = ''
              renderer.state.gamePassword = ''
              renderer.state.gameDescription = ''
              renderer.state.selectedGameName = ''
              renderer.state.selectedGameInfo = null
              renderer.state.joinGameListScroll = 0
              renderer.state.joinGameDetailsScroll = 0
              renderer.state.createGameError = null
            }
            const selectedChar = renderer.state.roster[renderer.state.selectedSlotIndex]
            if (selectedChar && !isDifficultyUnlocked(selectedChar, renderer.state.difficulty)) {
              renderer.state.difficulty = 'normal'
            }
            renderer.state.lobbySubPanel = 'create'
            renderer.setActiveInput('gameName', false)
          },
        },
        {
          id: 'lobby_tab_join',
          x: 653,
          y: 449,
          w: 119,
          h: 20,
          sprite: 'btn-chatrighttop.png',
          label: L.join,
          onClick: () => {
            if (renderer.state.lobbySubPanel !== 'join') {
              const prevTypedName = renderer.state.gameName.trim()
              if (prevTypedName) {
                recordRecentRealmGameName(prevTypedName)
              }
              renderer.state.gameName = ''
              renderer.state.gamePassword = ''
              renderer.state.selectedGameName = ''
              renderer.state.selectedGameInfo = null
              renderer.state.joinGameListScroll = 0
              renderer.state.joinGameDetailsScroll = 0
              renderer.state.createGameError = null
            }
            renderer.state.lobbySubPanel = 'join'
            renderer.setActiveInput('gameName', false)
            if (renderer.asyncHandlers?.onListGames) {
              void renderer.asyncHandlers.onListGames(renderer.state)
            }
          },
        },
        {
          id: 'lobby_tab_channel',
          x: 535,
          y: 470,
          w: 79,
          h: 20,
          sprite: 'btn-chatright.png',
          label: L.channel,
          onClick: () => {},
        },
        {
          id: 'lobby_tab_ladder',
          x: 614,
          y: 470,
          w: 79,
          h: 20,
          sprite: 'btn-chatright.png',
          label: L.ladder,
          onClick: () => {},
        },
        {
          id: 'lobby_tab_quit',
          x: 693,
          y: 470,
          w: 79,
          h: 20,
          sprite: 'btn-chatright.png',
          label: L.quit,
          onClick: () => {
            leaveLobbyToCharSelect(renderer)
          },
        },
        // Create / Join Game sub-panel buttons (`CancelButtonBlank.dc6` 96x32 @ (433,401) & `GameButtonBlank.dc6` 172x32 @ (594,401))
        {
          id: 'create_game_cancel',
          x: 433,
          y: 401,
          w: 96,
          h: 32,
          sprite: 'btn-create-cancel.png',
          label: renderer.requireStr(5103, 'cancel'),
          onClick: () => {
            renderer.state.gameName = ''
            renderer.state.gamePassword = ''
            renderer.state.gameDescription = ''
            renderer.state.selectedGameName = ''
            renderer.state.selectedGameInfo = null
            renderer.state.joinGameDetailsScroll = 0
            renderer.state.createGameError = null
            renderer.setActiveInput('gameName', false)
          },
        },
        {
          id: 'create_game_submit',
          x: 594,
          y: 401,
          w: 172,
          h: 32,
          sprite: 'btn-game.png',
          label:
            renderer.state.lobbySubPanel === 'join'
              ? renderer.requireStr(5151, 'lobby.joinGameBtn')
              : renderer.requireStr(5150, 'lobby.createGameBtn'),
          disabled:
            renderer.state.lobbySubPanel === 'join'
              ? !canSubmitJoinGame(renderer.state)
              : !canSubmitCreateGame(renderer.state),
          onClick: () => {
            if (renderer.state.lobbySubPanel === 'join') {
              triggerJoinGame(renderer)
            } else {
              triggerCreateGame(renderer)
            }
          },
        },
      ]
    }

    default:
      return []
  }
}

export function triggerCreateGame(renderer: FrontendRendererContext): void {
  if (renderer.asyncHandlers?.onCreateGame) {
    void renderer.asyncHandlers.onCreateGame(renderer.state)
    return
  }
  if (submitCreateGame(renderer.state)) {
    renderer.onEnterDoorLoading?.(renderer.state)
  }
}

export function triggerJoinGame(renderer: FrontendRendererContext): void {
  const targetName = (renderer.state.gameName || renderer.state.selectedGameName).trim()
  if (!targetName) {
    return
  }
  renderer.state.gameName = targetName
  renderer.state.createGameError = null
  if (renderer.asyncHandlers?.onJoinGame) {
    void renderer.asyncHandlers.onJoinGame(renderer.state, targetName, renderer.state.gamePassword)
    return
  }
  if (submitCreateGame(renderer.state)) {
    renderer.onEnterDoorLoading?.(renderer.state)
  }
}

function sendExplicitLobbyChatCommand(renderer: FrontendRendererContext, command: string): void {
  const trimmed = command.trim().slice(0, LOBBY_CHAT_INPUT_MAX_CHARS)
  if (!trimmed) return
  if (renderer.asyncHandlers?.onSendChat) {
    void renderer.asyncHandlers.onSendChat(renderer.state, trimmed)
  }
}

function triggerLobbyChatPrefixAction(
  renderer: FrontendRendererContext,
  prefix: '/w' | '/squelch' | '/unsquelch' | '/me',
  options: { readonly requiresTwoArgs: boolean },
): void {
  const current = renderer.state.chatInput.trim()
  if (current && !current.startsWith('/')) {
    const readyToSend = !options.requiresTwoArgs || /\S+\s+\S+/.test(current)
    if (readyToSend) {
      renderer.state.chatInput = `${prefix} ${current}`.slice(0, LOBBY_CHAT_INPUT_MAX_CHARS)
      sendChatMessage(renderer)
      return
    }
    renderer.state.chatInput = `${prefix} ${current} `.slice(0, LOBBY_CHAT_INPUT_MAX_CHARS)
    renderer.setActiveInput('chatInput')
    return
  }
  const lowerCurrent = current.toLowerCase()
  if (lowerCurrent === prefix || lowerCurrent.startsWith(`${prefix} `)) {
    const rest = current.slice(prefix.length).trim()
    if (rest && (!options.requiresTwoArgs || /\S+\s+\S+/.test(rest))) {
      sendChatMessage(renderer)
      return
    }
    renderer.state.chatInput = (rest ? `${prefix} ${rest} ` : `${prefix} `).slice(
      0,
      LOBBY_CHAT_INPUT_MAX_CHARS,
    )
    renderer.setActiveInput('chatInput')
    return
  }
  renderer.state.chatInput = `${prefix} `
  renderer.setActiveInput('chatInput')
}

export function leaveLobbyToCharSelect(renderer: FrontendRendererContext): void {
  renderer.lobbyCommandHistoryIndex = -1
  renderer.state.stage = 'char_select'
  renderer.state.stageTicks = 0
  renderer.setActiveInput(null, false)
  resetHeroAvatarAnims(renderer.state)
  void renderer.asyncHandlers?.onLeaveLobby?.(renderer.state)
}

export function sendChatMessage(renderer: FrontendRendererContext, keepFocus = false): void {
  const trimmed = renderer.state.chatInput.trim().slice(0, LOBBY_CHAT_INPUT_MAX_CHARS)
  renderer.lobbyCommandHistoryIndex = -1
  if (!trimmed) return
  // D2Multi.dll 0x6f9dcb30 -> 0x6f9db090: record up to 10 submitted slash commands for Tab recall.
  if (trimmed.startsWith('/')) {
    renderer.lobbyCommandHistory.unshift(trimmed)
    if (renderer.lobbyCommandHistory.length > LOBBY_CHAT_HISTORY_MAX_ENTRIES) {
      renderer.lobbyCommandHistory.length = LOBBY_CHAT_HISTORY_MAX_ENTRIES
    }
  }
  // Battle.net slash commands (e.g. /ann, /w, /r, /f, /whoami) are sent as BNCS SID_CHATCOMMAND (0x0E)
  // and their responses arrive via SID_CHATEVENT (0x0F). In online mode (`onSendChat`), OnlineSession
  // emits the single authoritative local echo for plain speech; only echo locally in offline preview mode.
  if (!trimmed.startsWith('/') && !renderer.asyncHandlers?.onSendChat) {
    const selectedChar = renderer.state.roster[renderer.state.selectedSlotIndex]
    const speaker = selectedChar?.name ?? renderer.state.accountName
    const formatted = `<${speaker}> ${trimmed}`
    renderer.state.chatMessages.push(formatted)
    renderer.state.chatEntries.push({
      text: formatted,
      color: 0,
      kind: 'chat',
    })
    while (renderer.state.chatMessages.length > LOBBY_CHAT_MAX_ENTRIES) {
      renderer.state.chatMessages.shift()
    }
    while (renderer.state.chatEntries.length > LOBBY_CHAT_MAX_ENTRIES) {
      renderer.state.chatEntries.shift()
    }
    renderer.state.lobbyChatScroll = 0
  }
  renderer.state.chatInput = ''
  if (renderer.state.activeInput === 'chatInput') {
    // Keep focus on Enter per D2Multi.dll 0x6f9dcb88 so desktop CJK IME / continuous chat stays active;
    // button clicks pass keepFocus=false so tapping Send does not force-open a mobile keyboard.
    renderer.onActiveInputChange?.('chatInput', keepFocus)
  }
  if (renderer.asyncHandlers?.onSendChat) {
    void renderer.asyncHandlers.onSendChat(renderer.state, trimmed)
  }
}

export function confirmPleaseRead(renderer: FrontendRendererContext): void {
  if (renderer.asyncHandlers?.onLogin) {
    void renderer.asyncHandlers.onLogin(renderer.state, true)
  } else {
    renderer.state.roster = []
    renderer.state.stage = 'char_select'
    renderer.state.stageTicks = 0
    renderer.setActiveInput(null, false)
  }
}
