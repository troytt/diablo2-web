/** Pointer, wheel, keyboard, and editbox field value handlers for `FrontendRenderer`. */

import {
  agreeTermsOfUse,
  backspaceCreateAccountChar,
  cancelConnecting,
  cancelCreateAccount,
  cancelPleaseRead,
  clickBattleNetButton,
  cycleCreateAccountFocus,
  disagreeTermsOfUse,
  dismissPopupModal,
  isValidAccountChar,
  scrollTermsOfUse,
  submitBattleNetLogin,
  submitCreateAccountForm,
  typeCreateAccountChar,
} from './flow/auth-flow.ts'
import {
  CAMPFIRE_CLASS_ORDER,
  getCampfireSlotHitBox,
  resetHeroAvatarAnims,
} from './flow/campfire-layout.ts'
import { hoverCampfireClass, selectCampfireClass } from './flow/char-create-flow.ts'
import {
  SINGLE_PLAYER_DIFFICULTY_DIALOG_113C,
  closeConfirmDialog,
  closeSinglePlayerDifficultyDialog,
  setConfirmDialogFocus,
  toggleConfirmDialogFocus,
} from './flow/confirm-dialogs.ts'
import { toggleChatGem } from './flow/lobby-games-flow.ts'
import {
  getCharSelectMaxScrollStep,
  scrollCharSelectRoster,
  selectCharSelectSlot,
} from './flow/roster-flow.ts'
import {
  canAcceptCharNameChar,
  isDifficultyUnlocked,
  isValidCharacterName,
} from './flow/shared.ts'
import type {
  ActiveInputField,
  CampfireClassId,
  GameDifficulty,
} from './flow/types.ts'
import {
  getTermsMaxScrollLine,
  getWrappedJoinGameDetailLines,
  getWrappedLobbyChatLines,
} from './frontend-bitmap-font.ts'
import { SINGLE_PLAYER_RECORD_CHECKBOX } from './frontend-constants.ts'
import type { FrontendRendererContext } from './frontend-context.ts'
import {
  acceptActiveConfirmDialog,
  confirmCharSelect,
  getActiveConfirmDialog,
  handleChooseSinglePlayerDifficulty,
  isInsideConfirmDialogFrame,
  isSinglePlayerDifficultyDialogOpen,
  submitCharCreateFromUi,
} from './frontend-dialogs.ts'
import {
  confirmPleaseRead,
  leaveLobbyToCharSelect,
  sendChatMessage,
  triggerCreateGame,
  triggerJoinGame,
} from './frontend-stage-buttons.ts'
import { finishEndGame, isInsideEndGameOk } from './screens/lobby-screens.ts'
import { LOBBY_CHAT_INPUT_MAX_CHARS, isPrintableChar113c } from '../../common/chat/chat-113c.ts'

/**
 * Convert a pointer event on `this.canvas` to 800x600 logical coordinates.
 */
export function eventToCanvasCoords(renderer: FrontendRendererContext, e: MouseEvent): { x: number; y: number } {
  const rect = renderer.canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return { x: 400, y: 300 }
  const x = ((e.clientX - rect.left) / rect.width) * 800
  const y = ((e.clientY - rect.top) / rect.height) * 600
  return {
    x: Math.max(0, Math.min(792, x)),
    y: Math.max(0, Math.min(592, y)),
  }
}

export function handleMouseMove(renderer: FrontendRendererContext, x: number, y: number, nowMs = performance.now()): void {
  renderer.lastMouseX = x
  renderer.lastMouseY = y
  renderer.cursor.handleMouseMove(x, y, nowMs)
  if (renderer.state.stage === 'char_create') {
    let found: CampfireClassId | null = null
    for (const id of CAMPFIRE_CLASS_ORDER) {
      const hb = getCampfireSlotHitBox(renderer.state.campfireClasses[id])
      if (x >= hb.x && x < hb.x + hb.w && y >= hb.y && y < hb.y + hb.h) {
        found = id
        break
      }
    }
    hoverCampfireClass(renderer.state, found)
  }
}

export function handleMouseDown(renderer: FrontendRendererContext, x: number, y: number, nowMs = performance.now()): void {
  renderer.inputVersion += 1
  renderer.cursor.handleMouseDown(nowMs)
  renderer.pressedButtonId = null
  renderer.confirmDialogMouseDownOutside = false
  if (renderer.state.stage === 'disconnect_error') return
  if (renderer.state.stage === 'end_game') {
    // 0x6faf2f00: pressed only when the button-down lands inside the OK button.
    if (renderer.state.endGame) renderer.state.endGame.pressed = isInsideEndGameOk(renderer, x, y)
    return
  }
  for (const btn of renderer.getActiveButtons()) {
    if (!btn.disabled && x >= btn.x && x <= btn.x + btn.w && y >= btn.y && y <= btn.y + btn.h) {
      renderer.pressedButtonId = btn.id
      return
    }
  }
  if (renderer.state.popupModal === null && getActiveConfirmDialog(renderer) !== null) {
    renderer.confirmDialogMouseDownOutside = !isInsideConfirmDialogFrame(x, y)
  }
}

export function handleMouseUp(renderer: FrontendRendererContext, x: number, y: number, nowMs = performance.now()): void {
  renderer.inputVersion += 1
  renderer.cursor.handleMouseUp(nowMs)
  const pressedId = renderer.pressedButtonId
  const wasConfirmOutside = renderer.confirmDialogMouseDownOutside
  renderer.pressedButtonId = null
  renderer.confirmDialogMouseDownOutside = false

  if (renderer.state.stage === 'disconnect_error') return
  if (renderer.state.stage === 'end_game') {
    // 0x6faf2e70: always releases the button; a release inside it ends the screen.
    if (renderer.state.endGame) renderer.state.endGame.pressed = false
    if (isInsideEndGameOk(renderer, x, y)) {
      renderer.onPlaySound?.(4)
      finishEndGame(renderer)
    }
    return
  }

  for (const btn of renderer.getActiveButtons()) {
    if (
      !btn.disabled &&
      btn.id === pressedId &&
      x >= btn.x &&
      x <= btn.x + btn.w &&
      y >= btn.y &&
      y <= btn.y + btn.h
    ) {
      renderer.onPlaySound?.(4)
      renderer.focusRequestedInClick = false
      let focused = false
      try {
        btn.onClick()
        focused = renderer.focusRequestedInClick
      } finally {
        renderer.focusRequestedInClick = false
      }
      if (!focused) {
        renderer.blurImeSink()
      }
      return
    }
  }

  if (renderer.state.popupModal !== null) {
    renderer.blurImeSink()
    return
  }

  if (getActiveConfirmDialog(renderer) !== null) {
    if (wasConfirmOutside && !isInsideConfirmDialogFrame(x, y)) {
      renderer.onPlaySound?.(4)
      closeConfirmDialog(renderer.state)
    }
    renderer.blurImeSink()
    return
  }

  if (isSinglePlayerDifficultyDialogOpen(renderer)) {
    renderer.blurImeSink()
    return
  }

  // Stage-specific non-button interactions (editboxes, scrollbars, campfire heroes, character slots, checkboxes, radio buttons, chat gem)
  if (renderer.state.stage === 'bnet_terms_of_use') {
    const maxLine = getTermsMaxScrollLine(renderer)
    if (x >= 630 && x <= 682 && y >= 145 && y <= 165) {
      renderer.onPlaySound?.(4)
      scrollTermsOfUse(renderer.state, -1, maxLine)
    } else if (x >= 630 && x <= 682 && y >= 425 && y <= 469) {
      renderer.onPlaySound?.(4)
      scrollTermsOfUse(renderer.state, 1, maxLine)
    } else if (x >= 630 && x <= 682 && y > 165 && y < 425) {
      const ratio = Math.max(0, Math.min(1, (y - 165) / (425 - 165)))
      const targetLine = Math.round(ratio * maxLine)
      scrollTermsOfUse(renderer.state, targetLine - renderer.state.termsScrollLine, maxLine)
    }
    renderer.blurImeSink()
    return
  }

  if (renderer.state.stage === 'bnet_login') {
    if (x >= 278 && x <= 521 && y >= 316 && y <= 347) {
      renderer.setActiveInput('accountName')
    } else if (x >= 278 && x <= 521 && y >= 376 && y <= 407) {
      renderer.setActiveInput('accountPassword')
    } else {
      renderer.blurImeSink()
    }
    return
  }

  if (renderer.state.stage === 'bnet_create_account') {
    if (x >= 278 && x <= 521 && y >= 318 && y <= 352) {
      renderer.setActiveInput('accountName')
    } else if (x >= 278 && x <= 521 && y >= 372 && y <= 411) {
      renderer.setActiveInput('accountPassword')
    } else if (x >= 278 && x <= 521 && y >= 426 && y <= 471) {
      renderer.setActiveInput('accountVerifyPassword')
    } else {
      renderer.blurImeSink()
    }
    return
  }

  if (renderer.state.stage === 'char_create') {
    // Check if a campfire class was clicked using frame-0 cel bounds (`0x6f8f07c0`, #703)
    for (const id of CAMPFIRE_CLASS_ORDER) {
      const hb = getCampfireSlotHitBox(renderer.state.campfireClasses[id])
      if (x >= hb.x && x < hb.x + hb.w && y >= hb.y && y < hb.y + hb.h) {
        renderer.onPlaySound?.(4)
        selectCampfireClass(renderer.state, id)
        renderer.setActiveInput('charName', false)
        return
      }
    }
    if (renderer.state.selectedClass) {
      if (x >= 318 && x <= 493 && y >= 465 && y <= 515) {
        renderer.setActiveInput('charName')
        return
      }
      if (x >= 318 && x <= 520 && y >= 518 && y <= 536) {
        renderer.onPlaySound?.(4)
        renderer.state.isExpansion = !renderer.state.isExpansion
        renderer.blurImeSink()
        return
      }
      if (x >= 318 && x <= 480 && y >= 538 && y <= 556) {
        renderer.onPlaySound?.(4)
        renderer.state.isHardcore = !renderer.state.isHardcore
        renderer.blurImeSink()
        return
      }
      if (renderer.state.playMode !== 'single' && x >= 318 && x <= 510 && y >= 558 && y <= 576) {
        renderer.onPlaySound?.(4)
        renderer.state.isLadder = !renderer.state.isLadder
        renderer.blurImeSink()
        return
      }
    }
    renderer.blurImeSink()
    return
  }

  if (renderer.state.stage === 'char_select') {
    renderer.setActiveInput(null, false)
    if (
      renderer.state.playMode === 'single' &&
      x >= SINGLE_PLAYER_RECORD_CHECKBOX.x &&
      x <= SINGLE_PLAYER_RECORD_CHECKBOX.x + SINGLE_PLAYER_RECORD_CHECKBOX.w &&
      y >= SINGLE_PLAYER_RECORD_CHECKBOX.y &&
      y <= SINGLE_PLAYER_RECORD_CHECKBOX.y + SINGLE_PLAYER_RECORD_CHECKBOX.h
    ) {
      renderer.onPlaySound?.(4)
      renderer.state.recordSinglePlayer = renderer.state.recordSinglePlayer !== true
      return
    }
    const maxSteps = getCharSelectMaxScrollStep(renderer.state.roster.length)
    if (maxSteps > 0 && x >= 581 && x <= 602 && y >= 85 && y <= 457) {
      renderer.onPlaySound?.(4)
      if (y <= 112) {
        scrollCharSelectRoster(renderer.state, -1)
      } else if (y >= 435) {
        scrollCharSelectRoster(renderer.state, 1)
      } else {
        const ratio = Math.max(0, Math.min(1, (y - 112) / (435 - 112)))
        const targetStep = Math.round(ratio * maxSteps)
        renderer.state.charSelectScrollOffset = targetStep * 2
      }
      return
    }
    const curStep = Math.max(
      0,
      Math.min(maxSteps, Math.floor(Math.max(0, renderer.state.charSelectScrollOffset ?? 0) / 2)),
    )
    const scrollOffset = curStep * 2
    for (let i = 0; i < 8; i++) {
      const rosterIdx = scrollOffset + i
      if (rosterIdx >= renderer.state.roster.length) break
      const col = i % 2
      const row = Math.floor(i / 2)
      const slotX = col === 0 ? 37 : 309
      const slotY = 85 + row * 93
      if (x >= slotX && x <= slotX + 272 && y >= slotY && y <= slotY + 93) {
        renderer.onPlaySound?.(4)
        if (renderer.lastClickSlotIndex === rosterIdx && nowMs - renderer.lastClickSlotTime < 450) {
          selectCharSelectSlot(renderer.state, rosterIdx)
          confirmCharSelect(renderer)
        } else {
          selectCharSelectSlot(renderer.state, rosterIdx)
          renderer.lastClickSlotIndex = rosterIdx
          renderer.lastClickSlotTime = nowMs
        }
        return
      }
    }
    return
  }

  if (renderer.state.stage === 'bnet_lobby') {
    // Chat Gem at (398, 461, 20x24)
    if (x >= 392 && x <= 424 && y >= 455 && y <= 485) {
      renderer.onPlaySound?.(4)
      toggleChatGem(
        renderer.state,
        renderer.manifest
          ? renderer.getLocalizedStrings()
          : undefined,
      )
      renderer.blurImeSink()
      return
    }
    // Left Chat Input box
    if (x >= 28 && x <= 363 && y >= 418 && y <= 446) {
      renderer.setActiveInput('chatInput')
      return
    }
    if (renderer.state.lobbySubPanel === 'join') {
      // Side-by-side Join Game editboxes (`0x6f9ea600` & `0x6f9ea630`):
      // - `gameName` inside gold border `(425, 123, 167, 25)`
      // - `gamePassword` inside gold border `(599, 123, 168, 25)`
      if (x >= 425 && x <= 592 && y >= 123 && y <= 148) {
        renderer.setActiveInput('gameName')
        return
      }
      if (x >= 599 && x <= 767 && y >= 123 && y <= 148) {
        renderer.setActiveInput('gamePassword')
        return
      }
      // Left Game List scrollbar (`x = 592, y = 214..394`, `w = 12`)
      if (x >= 590 && x <= 606 && y >= 214 && y <= 394) {
        const maxListScroll = Math.max(0, renderer.state.realmGames.length - 11)
        if (y <= 228) {
          renderer.onPlaySound?.(4)
          renderer.state.joinGameListScroll = Math.max(0, renderer.state.joinGameListScroll - 1)
        } else if (y >= 380) {
          renderer.onPlaySound?.(4)
          renderer.state.joinGameListScroll = Math.min(
            maxListScroll,
            renderer.state.joinGameListScroll + 1,
          )
        } else {
          const ratio = Math.max(0, Math.min(1, (y - 228) / (380 - 228)))
          renderer.state.joinGameListScroll = Math.round(ratio * maxListScroll)
        }
        renderer.blurImeSink()
        return
      }
      // Right Game Details scrollbar (`x = 753, y = 192..394`, `w = 12`)
      if (x >= 751 && x <= 767 && y >= 192 && y <= 394) {
        const maxDetailScroll = Math.max(0, getWrappedJoinGameDetailLines(renderer).length - 14)
        if (y <= 206) {
          renderer.onPlaySound?.(4)
          renderer.state.joinGameDetailsScroll = Math.max(0, renderer.state.joinGameDetailsScroll - 1)
        } else if (y >= 380) {
          renderer.onPlaySound?.(4)
          renderer.state.joinGameDetailsScroll = Math.min(
            maxDetailScroll,
            renderer.state.joinGameDetailsScroll + 1,
          )
        } else {
          const ratio = Math.max(0, Math.min(1, (y - 206) / (380 - 206)))
          renderer.state.joinGameDetailsScroll = Math.round(ratio * maxDetailScroll)
        }
        renderer.blurImeSink()
        return
      }
      // Left Game List rows (`0x6f9ea660` & `0x6f9e4730`: `x = 432, y = 220 + i*15, w = 160, h = 173`)
      if (x >= 428 && x <= 589 && y >= 216 && y <= 393) {
        const listVisibleRows = 11
        const maxListScroll = Math.max(0, renderer.state.realmGames.length - listVisibleRows)
        const startIdx = Math.max(0, Math.min(renderer.state.joinGameListScroll, maxListScroll))
        const relRow = Math.floor(Math.max(0, y - 220) / 15)
        if (relRow >= 0 && relRow < listVisibleRows) {
          const game = renderer.state.realmGames[startIdx + relRow]
          if (game) {
            renderer.onPlaySound?.(4)
            renderer.state.selectedGameName = game.name
            renderer.state.gameName = game.name
            renderer.setActiveInput('gameName', false)
            renderer.state.joinGameDetailsScroll = 0
            renderer.state.createGameError = null
            if (
              renderer.lastClickJoinGameName === game.name &&
              nowMs - renderer.lastClickJoinGameTime < 500
            ) {
              renderer.lastClickJoinGameName = ''
              renderer.lastClickJoinGameTime = 0
              triggerJoinGame(renderer)
            } else {
              renderer.lastClickJoinGameName = game.name
              renderer.lastClickJoinGameTime = nowMs
              if (renderer.asyncHandlers?.onSelectJoinGame) {
                void renderer.asyncHandlers.onSelectJoinGame(renderer.state, game.name)
              }
            }
          }
        }
        renderer.blurImeSink()
        return
      }
      renderer.blurImeSink()
      return
    }
    // Vertically stacked Create Game editboxes (`0x6f9ea990..0x6f9eab10`)
    if (x >= 427 && x <= 615 && y >= 137 && y <= 162) {
      renderer.setActiveInput('gameName')
      return
    }
    if (x >= 427 && x <= 615 && y >= 191 && y <= 216) {
      renderer.setActiveInput('gamePassword')
      return
    }
    if (x >= 427 && x <= 769 && y >= 245 && y <= 270) {
      renderer.setActiveInput('gameDescription')
      return
    }
    // Max Number of Players label & editbox (`x = 427..705, y = 276..310`)
    if (x >= 427 && x <= 705 && y >= 276 && y <= 310) {
      renderer.setActiveInput('maxPlayers')
      return
    }
    // Character Difference checkbox (`x = 431..649, y = 315..346`)
    if (x >= 431 && x <= 649 && y >= 315 && y <= 346) {
      renderer.onPlaySound?.(4)
      renderer.state.charDifferenceEnabled = !renderer.state.charDifferenceEnabled
      if (renderer.state.charDifferenceEnabled) {
        if (!renderer.state.charDifference.trim()) {
          renderer.state.charDifference = '99'
        }
        renderer.setActiveInput('charDifference')
      } else if (renderer.state.activeInput === 'charDifference') {
        renderer.setActiveInput('gameName', false)
      } else {
        renderer.blurImeSink()
      }
      return
    }
    // Character Difference editbox (`x = 650..705, y = 313..346`)
    if (x >= 650 && x <= 705 && y >= 313 && y <= 346) {
      renderer.state.charDifferenceEnabled = true
      if (!renderer.state.charDifference.trim()) {
        renderer.state.charDifference = '99'
      }
      renderer.setActiveInput('charDifference')
      return
    }
    // Difficulty radio buttons (`Normal`, `Nightmare`, `Hell` gated by character progression)
    const selectedChar = renderer.state.roster[renderer.state.selectedSlotIndex]
    const diffs: { id: GameDifficulty; x: number; w: number }[] = [
      { id: 'normal', x: 430, w: 95 },
      { id: 'nightmare', x: 555, w: 125 },
      { id: 'hell', x: 698, w: 80 },
    ]
    for (const d of diffs) {
      if (x >= d.x && x <= d.x + d.w && y >= 364 && y <= 388) {
        if (isDifficultyUnlocked(selectedChar, d.id)) {
          renderer.onPlaySound?.(4)
          renderer.state.difficulty = d.id
          renderer.state.createGameError = null
        }
        renderer.blurImeSink()
        return
      }
    }
    renderer.blurImeSink()
    return
  }
  renderer.blurImeSink()
}

export function handleWheel(renderer: FrontendRendererContext, deltaY: number, x?: number, y?: number): void {
  renderer.inputVersion += 1
  if (
    renderer.state.popupModal !== null ||
    getActiveConfirmDialog(renderer) !== null ||
    isSinglePlayerDifficultyDialogOpen(renderer)
  ) {
    return
  }
  if (renderer.state.stage === 'bnet_terms_of_use') {
    const deltaLines = deltaY > 0 ? 3 : deltaY < 0 ? -3 : 0
    if (deltaLines !== 0) {
      scrollTermsOfUse(renderer.state, deltaLines, getTermsMaxScrollLine(renderer))
    }
  } else if (renderer.state.stage === 'char_select') {
    const deltaRows = deltaY > 0 ? 1 : deltaY < 0 ? -1 : 0
    if (deltaRows !== 0) {
      scrollCharSelectRoster(renderer.state, deltaRows)
    }
  } else if (renderer.state.stage === 'bnet_lobby') {
    const deltaLines = deltaY > 0 ? 3 : deltaY < 0 ? -3 : 0
    if (deltaLines !== 0) {
      const px = x ?? renderer.lastMouseX
      const py = y ?? renderer.lastMouseY
      if (px >= 24 && px <= 385 && py >= 100 && py <= 412) {
        const maxChatScroll = Math.max(0, getWrappedLobbyChatLines(renderer).length - 14)
        const cur = renderer.state.lobbyChatScroll ?? 0
        renderer.state.lobbyChatScroll = Math.max(0, Math.min(maxChatScroll, cur - deltaLines))
      } else if (renderer.state.lobbySubPanel === 'join') {
        if (px >= 605 && px <= 768 && py >= 191 && py <= 395) {
          const maxDetailScroll = Math.max(0, getWrappedJoinGameDetailLines(renderer).length - 14)
          renderer.state.joinGameDetailsScroll = Math.max(
            0,
            Math.min(maxDetailScroll, renderer.state.joinGameDetailsScroll + deltaLines),
          )
        } else if (px >= 425 && px < 605 && py >= 191 && py <= 395) {
          const maxListScroll = Math.max(0, renderer.state.realmGames.length - 11)
          renderer.state.joinGameListScroll = Math.max(
            0,
            Math.min(maxListScroll, renderer.state.joinGameListScroll + deltaLines),
          )
        }
      }
    }
  }
}

export function handleKeyDown(renderer: FrontendRendererContext, e: KeyboardEvent): void {
  renderer.inputVersion += 1
  if (renderer.state.stage === 'in_game' || renderer.state.stage === 'door_loading') return
  if (renderer.state.stage === 'disconnect_error') {
    // 0x6faf5167 registers no keyboard handler while the 600-frame disconnect error overlay runs.
    e.preventDefault()
    return
  }

  if (renderer.state.stage === 'end_game') {
    // 0x6faf2170 (WM_KEYDOWN): any key that was not already down (lParam bit 30) ends the screen.
    e.preventDefault()
    if (!e.repeat) {
      renderer.onPlaySound?.(4)
      finishEndGame(renderer)
    }
    return
  }

  if (renderer.state.popupModal !== null) {
    if (e.key === 'Enter' || e.key === 'Escape' || e.key === ' ') {
      e.preventDefault()
      renderer.onPlaySound?.(4)
      dismissPopupModal(renderer.state)
    }
    return
  }

  const activeConfirm = getActiveConfirmDialog(renderer)
  if (activeConfirm !== null) {
    e.preventDefault()
    if (e.repeat) return
    if (e.key === 'Escape') {
      renderer.onPlaySound?.(4)
      closeConfirmDialog(renderer.state)
      return
    }
    if (e.key === 'ArrowLeft') {
      renderer.onPlaySound?.(4)
      setConfirmDialogFocus(renderer.state, 'cancel')
      return
    }
    if (e.key === 'ArrowRight') {
      renderer.onPlaySound?.(4)
      setConfirmDialogFocus(renderer.state, 'confirm')
      return
    }
    if (e.key === 'Tab') {
      renderer.onPlaySound?.(4)
      toggleConfirmDialogFocus(renderer.state)
      return
    }
    if (e.key === 'Enter' || e.key === ' ') {
      renderer.onPlaySound?.(4)
      if (activeConfirm.focusedButton === 'confirm') {
        acceptActiveConfirmDialog(renderer)
      } else {
        closeConfirmDialog(renderer.state)
      }
      return
    }
    return
  }

  if (isSinglePlayerDifficultyDialogOpen(renderer)) {
    // Dialog hotkeys (`D2Launch.dll` `.data` `0x6fa62ea0..0x6fa62f90`): VK 'R' / 'N' / 'H', VK_ESCAPE closes.
    e.preventDefault()
    if (e.repeat) return
    if (e.key === 'Escape') {
      renderer.onPlaySound?.(4)
      closeSinglePlayerDifficultyDialog(renderer.state)
      return
    }
    const key = e.key.toLowerCase()
    const selected = renderer.state.roster[renderer.state.selectedSlotIndex]
    for (const b of SINGLE_PLAYER_DIFFICULTY_DIALOG_113C.buttons) {
      if (b.hotkey === key && isDifficultyUnlocked(selected, b.difficulty)) {
        renderer.onPlaySound?.(4)
        handleChooseSinglePlayerDifficulty(renderer, b.difficulty)
        return
      }
    }
    return
  }

  if (renderer.state.stage === 'char_select' && renderer.state.roster.length > 0) {
    const maxIdx = renderer.state.roster.length - 1
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      selectCharSelectSlot(renderer.state, Math.max(0, renderer.state.selectedSlotIndex - 2))
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      selectCharSelectSlot(renderer.state, Math.min(maxIdx, renderer.state.selectedSlotIndex + 2))
      return
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      selectCharSelectSlot(renderer.state, Math.max(0, renderer.state.selectedSlotIndex - 1))
      return
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      selectCharSelectSlot(renderer.state, Math.min(maxIdx, renderer.state.selectedSlotIndex + 1))
      return
    }
    if (e.key === 'PageUp') {
      e.preventDefault()
      scrollCharSelectRoster(renderer.state, -4)
      return
    }
    if (e.key === 'PageDown') {
      e.preventDefault()
      scrollCharSelectRoster(renderer.state, 4)
      return
    }
  }

  if (renderer.state.stage === 'bnet_terms_of_use') {
    const maxLine = getTermsMaxScrollLine(renderer)
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      scrollTermsOfUse(renderer.state, -2, maxLine)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      scrollTermsOfUse(renderer.state, 2, maxLine)
      return
    }
    if (e.key === 'PageUp') {
      e.preventDefault()
      scrollTermsOfUse(renderer.state, -15, maxLine)
      return
    }
    if (e.key === 'PageDown') {
      e.preventDefault()
      scrollTermsOfUse(renderer.state, 15, maxLine)
      return
    }
  }

  if (e.key === 'Escape') {
    e.preventDefault()
    if (renderer.state.stage === 'bnet_connecting') {
      renderer.onPlaySound?.(4)
      cancelConnecting(renderer.state)
      renderer.setActiveInput(null, false)
    } else if (renderer.state.stage === 'bnet_login') {
      renderer.onPlaySound?.(4)
      renderer.state.stage = 'main_menu'
      renderer.state.stageTicks = 0
      renderer.setActiveInput(null, false)
    } else if (renderer.state.stage === 'bnet_terms_of_use') {
      renderer.onPlaySound?.(4)
      disagreeTermsOfUse(renderer.state)
      renderer.setActiveInput(renderer.state.activeInput, false)
    } else if (renderer.state.stage === 'bnet_create_account') {
      renderer.onPlaySound?.(4)
      cancelCreateAccount(renderer.state)
      renderer.setActiveInput(renderer.state.activeInput, false)
    } else if (renderer.state.stage === 'bnet_please_read') {
      renderer.onPlaySound?.(4)
      cancelPleaseRead(renderer.state)
      renderer.setActiveInput(renderer.state.activeInput, false)
    } else if (renderer.state.stage === 'char_create') {
      renderer.onPlaySound?.(4)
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
    } else if (renderer.state.stage === 'char_select') {
      renderer.onPlaySound?.(4)
      renderer.state.stage = 'main_menu'
      renderer.state.stageTicks = 0
      renderer.setActiveInput(null, false)
      renderer.asyncHandlers?.onFrontendStageChange?.(renderer.state)
    } else if (renderer.state.stage === 'bnet_lobby') {
      renderer.onPlaySound?.(4)
      leaveLobbyToCharSelect(renderer)
    }
    return
  }

  if (e.key === 'Enter') {
    e.preventDefault()
    const localizedRecord = renderer.manifest
      ? renderer.getLocalizedStrings()
      : undefined
    if (renderer.state.stage === 'main_menu') {
      renderer.onPlaySound?.(4)
      clickBattleNetButton(renderer.state, localizedRecord)
      if (renderer.asyncHandlers?.onConnect) {
        void renderer.asyncHandlers.onConnect(renderer.state)
      }
    } else if (renderer.state.stage === 'bnet_login') {
      renderer.onPlaySound?.(4)
      if (renderer.asyncHandlers?.onLogin) {
        void renderer.asyncHandlers.onLogin(renderer.state, false)
      } else {
        submitBattleNetLogin(renderer.state)
      }
    } else if (renderer.state.stage === 'bnet_terms_of_use') {
      renderer.onPlaySound?.(4)
      agreeTermsOfUse(renderer.state)
    } else if (renderer.state.stage === 'bnet_create_account') {
      renderer.onPlaySound?.(4)
      submitCreateAccountForm(renderer.state, localizedRecord)
    } else if (renderer.state.stage === 'bnet_please_read') {
      renderer.onPlaySound?.(4)
      confirmPleaseRead(renderer)
    } else if (renderer.state.stage === 'char_create') {
      if (!renderer.state.selectedClass || !isValidCharacterName(renderer.state.charName)) {
        return
      }
      renderer.onPlaySound?.(4)
      submitCharCreateFromUi(renderer)
    } else if (renderer.state.stage === 'char_select') {
      renderer.onPlaySound?.(4)
      confirmCharSelect(renderer)
    } else if (renderer.state.stage === 'bnet_lobby') {
      if (renderer.state.activeInput === 'chatInput') {
        renderer.onPlaySound?.(4)
        sendChatMessage(renderer, true)
      } else if (renderer.state.lobbySubPanel === 'join') {
        renderer.onPlaySound?.(4)
        triggerJoinGame(renderer)
      } else {
        renderer.onPlaySound?.(4)
        triggerCreateGame(renderer)
      }
    }
    return
  }

  if (e.key === 'Tab') {
    e.preventDefault()
    if (renderer.state.stage === 'bnet_login') {
      renderer.setActiveInput(
        renderer.state.activeInput === 'accountName' ? 'accountPassword' : 'accountName',
      )
    } else if (renderer.state.stage === 'bnet_create_account') {
      cycleCreateAccountFocus(renderer.state, e.shiftKey)
      renderer.setActiveInput(renderer.state.activeInput)
    } else if (renderer.state.stage === 'bnet_lobby') {
      // D2Multi.dll 0x6f9db8ab: Tab in the lobby chat editbox cycles the 10-entry slash-command history.
      if (
        renderer.state.activeInput === 'chatInput' &&
        !e.shiftKey &&
        renderer.lobbyCommandHistory.length > 0
      ) {
        renderer.lobbyCommandHistoryIndex =
          (renderer.lobbyCommandHistoryIndex + 1) % renderer.lobbyCommandHistory.length
        renderer.state.chatInput = renderer.lobbyCommandHistory[renderer.lobbyCommandHistoryIndex]!
        renderer.setActiveInput('chatInput')
        return
      }
      const order: ActiveInputField[] =
        renderer.state.lobbySubPanel === 'join'
          ? ['gameName', 'gamePassword', 'chatInput']
          : [
              'gameName',
              'gamePassword',
              'gameDescription',
              'maxPlayers',
              ...(renderer.state.charDifferenceEnabled ? (['charDifference'] as const) : []),
              'chatInput',
            ]
      const idx = order.indexOf(renderer.state.activeInput)
      const nextIdx = e.shiftKey
        ? (idx <= 0 ? order.length : idx) - 1
        : (idx + 1) % order.length
      renderer.setActiveInput(order[nextIdx]!)
    }
    return
  }

  if (renderer.state.stage === 'bnet_create_account') {
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault()
      backspaceCreateAccountChar(renderer.state)
      return
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      typeCreateAccountChar(renderer.state, e.key)
    }
    return
  }

  const field = renderer.state.activeInput
  if (!field) return

  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    if (field === 'maxPlayers') {
      e.preventDefault()
      const curNum = Number.parseInt(renderer.state.maxPlayers, 10)
      const base = Number.isFinite(curNum) ? curNum : 8
      const next = e.key === 'ArrowUp' ? Math.min(8, base + 1) : Math.max(1, base - 1)
      renderer.setFieldValue('maxPlayers', String(next))
      return
    }
    if (field === 'charDifference' && renderer.state.charDifferenceEnabled) {
      e.preventDefault()
      const curNum = Number.parseInt(renderer.state.charDifference, 10)
      const base = Number.isFinite(curNum) ? curNum : 99
      const next = e.key === 'ArrowUp' ? Math.min(99, base + 1) : Math.max(1, base - 1)
      renderer.setFieldValue('charDifference', String(next))
      return
    }
  }

  if (e.key === 'Backspace' || e.key === 'Delete') {
    e.preventDefault()
    renderer.setFieldValue(field, renderer.getFieldValue(field).slice(0, -1))
    return
  }

  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const ch = e.key
    const cur = renderer.getFieldValue(field)
    if (field === 'accountName' || field === 'bnet_account') {
      if (isValidAccountChar(ch) && cur.length < 15) {
        renderer.setFieldValue(field, cur + ch)
      }
    } else if (field === 'charName') {
      // Per D2Launch.dll 0x6fa52360 (`canAcceptCharNameChar`), only ASCII letters and at most 1 non-leading `-` or `_` (#697)
      if (canAcceptCharNameChar(cur, ch)) {
        renderer.setFieldValue(field, cur + ch)
      }
    } else if (field === 'gameName' || field === 'gamePassword') {
      if (/^[A-Za-z0-9_-]$/.test(ch) && cur.length < 15) {
        renderer.setFieldValue(field, cur + ch)
      }
    } else if (
      field === 'accountPassword' ||
      field === 'accountVerifyPassword' ||
      field === 'bnet_password' ||
      field === 'bnet_verify_password'
    ) {
      if (isPrintableChar113c(ch) && cur.length < 15) {
        renderer.setFieldValue(field, cur + ch)
      }
    } else if (field === 'maxPlayers') {
      if (/^[1-8]$/.test(ch)) {
        renderer.setFieldValue(field, ch)
      }
    } else if (field === 'charDifference') {
      if (renderer.state.charDifferenceEnabled && /^[0-9]$/.test(ch)) {
        if (cur.length === 0 || cur.length >= 2) {
          if (ch !== '0') {
            renderer.setFieldValue(field, ch)
          }
        } else {
          renderer.setFieldValue(field, cur + ch)
        }
      }
    } else if (field === 'gameDescription') {
      if (isPrintableChar113c(ch) && cur.length < 31) {
        renderer.setFieldValue(field, cur + ch)
      }
    } else if (field === 'chatInput') {
      if (isPrintableChar113c(ch) && cur.length < LOBBY_CHAT_INPUT_MAX_CHARS) {
        renderer.setFieldValue(field, cur + ch)
      }
    }
  }
}

export function getFieldValue(renderer: FrontendRendererContext, field: Exclude<ActiveInputField, null>): string {
  switch (field) {
    case 'accountName':
    case 'bnet_account':
      return renderer.state.accountName
    case 'accountPassword':
    case 'bnet_password':
      return renderer.state.accountPassword
    case 'accountVerifyPassword':
    case 'bnet_verify_password':
      return renderer.state.accountVerifyPassword
    case 'charName':
      return renderer.state.charName
    case 'gameName':
      return renderer.state.gameName
    case 'gamePassword':
      return renderer.state.gamePassword
    case 'gameDescription':
      return renderer.state.gameDescription
    case 'maxPlayers':
      return renderer.state.maxPlayers
    case 'charDifference':
      return renderer.state.charDifference
    case 'chatInput':
      return renderer.state.chatInput
  }
}

export function setFieldValue(renderer: FrontendRendererContext, field: Exclude<ActiveInputField, null>, val: string): void {
  switch (field) {
    case 'accountName':
    case 'bnet_account':
      renderer.state.accountName = val
      break
    case 'accountPassword':
    case 'bnet_password':
      renderer.state.accountPassword = val
      break
    case 'accountVerifyPassword':
    case 'bnet_verify_password':
      renderer.state.accountVerifyPassword = val
      break
    case 'charName':
      renderer.state.charName = val
      renderer.state.charCreateError = null
      break
    case 'gameName':
      renderer.state.gameName = val
      renderer.state.createGameError = null
      if (renderer.state.lobbySubPanel === 'join') {
        renderer.state.selectedGameName = ''
        renderer.state.selectedGameInfo = null
        renderer.state.joinGameDetailsScroll = 0
        const trimmed = val.trim()
        if (trimmed && renderer.asyncHandlers?.onTypeJoinGameName) {
          void renderer.asyncHandlers.onTypeJoinGameName(renderer.state, trimmed)
        }
      }
      break
    case 'gamePassword':
      renderer.state.gamePassword = val
      break
    case 'gameDescription':
      renderer.state.gameDescription = val
      break
    case 'maxPlayers':
      renderer.state.maxPlayers = val
      renderer.state.createGameError = null
      break
    case 'charDifference':
      renderer.state.charDifference = val
      renderer.state.createGameError = null
      break
    case 'chatInput':
      renderer.state.chatInput = val
      break
  }
}
