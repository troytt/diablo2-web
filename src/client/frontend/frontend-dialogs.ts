/** Front-end confirmation and Single Player difficulty dialog hitboxes, actions, and rendering. */

import { resetHeroAvatarAnims } from './flow/campfire-layout.ts'
import { submitCharacterCreate } from './flow/char-create-flow.ts'
import {
  CHAR_CONFIRM_DIALOG_113C,
  SINGLE_PLAYER_DIFFICULTY_DIALOG_113C,
  chooseSinglePlayerDifficulty,
  closeConfirmDialog,
  openHardcoreCreateConfirm,
  openSinglePlayerDifficultyDialog,
  syncConfirmDialogState,
} from './flow/confirm-dialogs.ts'
import { CANONICAL_FRONTEND_STRINGS_CHI, isChiFrontendActive } from './flow/localization.ts'
import { confirmCharacterSelect, ensureCharSelectSlotVisible } from './flow/roster-flow.ts'
import { isDifficultyUnlocked, isValidCharacterName } from './flow/shared.ts'
import type { FrontendConfirmDialogState, GameDifficulty } from './flow/types.ts'
import type {
  FrontendFontName,
  FrontendRendererContext,
  UiButtonDef,
} from './frontend-context.ts'
import { drawButton } from './frontend-widgets.ts'

export function getActiveConfirmDialog(renderer: FrontendRendererContext): FrontendConfirmDialogState | null {
  return syncConfirmDialogState(renderer.state)
}

export function isInsideConfirmDialogFrame(x: number, y: number): boolean {
  const f = CHAR_CONFIRM_DIALOG_113C.frame
  return x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h
}

export function getConfirmDialogButtons(renderer: FrontendRendererContext, dialog: FrontendConfirmDialogState): UiButtonDef[] {
  const cancelRect = CHAR_CONFIRM_DIALOG_113C.cancelButton
  const confirmRect = CHAR_CONFIRM_DIALOG_113C.confirmButton
  const cancelLabel = renderer.requireStr(5103, 'cancel')
  let confirmLabel: string
  if (dialog.kind === 'delete_character') {
    confirmLabel = isChiFrontendActive()
      ? (CANONICAL_FRONTEND_STRINGS_CHI.confirmDelete ?? '確認刪除')
      : 'DELETE'
  } else if (dialog.kind === 'convert_expansion') {
    confirmLabel = renderer.requireStr(5166, 'yes')
  } else {
    confirmLabel = renderer.requireStr(5102, 'ok')
  }
  return [
    {
      id: 'confirm_dialog_cancel',
      x: cancelRect.x,
      y: cancelRect.y,
      w: cancelRect.w,
      h: cancelRect.h,
      sprite: 'btn-popup-small.png',
      label: cancelLabel,
      onClick: () => {
        closeConfirmDialog(renderer.state)
      },
    },
    {
      id: 'confirm_dialog_accept',
      x: confirmRect.x,
      y: confirmRect.y,
      w: confirmRect.w,
      h: confirmRect.h,
      sprite: 'btn-popup-small.png',
      label: confirmLabel,
      onClick: () => {
        acceptActiveConfirmDialog(renderer)
      },
    },
  ]
}

export function acceptActiveConfirmDialog(renderer: FrontendRendererContext): void {
  const dialog = getActiveConfirmDialog(renderer)
  if (!dialog) return
  const { kind, targetName } = dialog
  closeConfirmDialog(renderer.state)
  if (kind === 'delete_character') {
    executeDeleteCharacter(renderer, targetName)
  } else if (kind === 'convert_expansion') {
    executeConvertCharacter(renderer, targetName)
  } else {
    executeCreateCharacter(renderer)
  }
}

function executeDeleteCharacter(renderer: FrontendRendererContext, charName: string): void {
  if (renderer.asyncHandlers?.onDeleteCharacter) {
    void renderer.asyncHandlers.onDeleteCharacter(renderer.state, charName)
    return
  }
  const idx = renderer.state.roster.findIndex((c) => c.name === charName)
  const targetIdx = idx >= 0 ? idx : renderer.state.selectedSlotIndex
  if (targetIdx < 0 || targetIdx >= renderer.state.roster.length) return
  renderer.state.roster.splice(targetIdx, 1)
  renderer.state.selectedSlotIndex = Math.max(
    0,
    Math.min(renderer.state.selectedSlotIndex, renderer.state.roster.length - 1),
  )
  ensureCharSelectSlotVisible(renderer.state, renderer.state.selectedSlotIndex)
  resetHeroAvatarAnims(renderer.state)
}

function executeConvertCharacter(renderer: FrontendRendererContext, charName: string): void {
  if (renderer.asyncHandlers?.onConvertCharacter) {
    void renderer.asyncHandlers.onConvertCharacter(renderer.state, charName)
    return
  }
  const target = renderer.state.roster.find((c) => c.name === charName)
  if (target && !target.isExpansion) {
    target.isExpansion = true
  }
}

function executeCreateCharacter(renderer: FrontendRendererContext): void {
  if (!renderer.state.selectedClass || !isValidCharacterName(renderer.state.charName)) {
    return
  }
  if (renderer.asyncHandlers?.onCreateCharacter) {
    void renderer.asyncHandlers.onCreateCharacter(renderer.state)
    return
  }
  const localizedRecord = renderer.manifest
    ? renderer.getLocalizedStrings()
    : undefined
  const created = submitCharacterCreate(renderer.state, localizedRecord)
  if (created && renderer.state.stage === 'door_loading') {
    renderer.onEnterDoorLoading?.(renderer.state)
  }
}

export function submitCharCreateFromUi(renderer: FrontendRendererContext): void {
  if (!renderer.state.selectedClass || !isValidCharacterName(renderer.state.charName)) {
    return
  }
  if (renderer.state.isHardcore && openHardcoreCreateConfirm(renderer.state)) {
    return
  }
  executeCreateCharacter(renderer)
}

export function renderConfirmDialog(renderer: FrontendRendererContext, dialog: FrontendConfirmDialogState): void {
  const f = CHAR_CONFIRM_DIALOG_113C.frame
  renderer.ctx.save()
  renderer.ctx.fillStyle = 'rgba(0, 0, 0, 0.42)'
  renderer.ctx.fillRect(0, 0, 800, 600)
  renderer.ctx.restore()

  const popupImg = renderer.images.get('popup-okcancel.png')
  if (popupImg) {
    renderer.ctx.drawImage(popupImg, f.x, f.y)
  }

  const centerX = f.x + Math.floor(f.w / 2)
  renderer.drawBitmapText(dialog.targetName, centerX, f.y + 13, {
    font: 'font16',
    color: dialog.isHardcore ? 1 : 4,
    align: 'center',
  })

  let bodyText: string
  if (dialog.kind === 'delete_character') {
    bodyText = renderer.requireStr(5163)
  } else if (dialog.kind === 'convert_expansion') {
    bodyText = `${renderer.requireStr(22734)} ${renderer.requireStr(22736)}`
  } else {
    bodyText = renderer.requireStr(5303)
  }
  const bodyMaxW = f.w - 26
  let bodyFont: FrontendFontName = 'font16'
  let bodyY = f.y + 34
  let lineStep = 15
  let maxLines = 5
  const font16Lines = renderer.wrapText(bodyText, bodyMaxW, 'font16')
  if (font16Lines.length > 5) {
    if (font16Lines.length <= 6) {
      bodyY = f.y + 30
      lineStep = 14
      maxLines = 6
    } else {
      const formal11Lines = renderer.wrapText(bodyText, f.w - 22, 'fontformal11')
      if (formal11Lines.length <= 7) {
        bodyFont = 'fontformal11'
        bodyY = f.y + 29
        lineStep = 13
        maxLines = 7
      } else {
        bodyFont = 'fontformal10'
        bodyY = f.y + 28
        lineStep = 12
        maxLines = 8
      }
    }
  }
  renderer.drawWrappedBitmapText(bodyText, centerX, bodyY, bodyFont === 'font16' ? bodyMaxW : f.w - 22, {
    font: bodyFont,
    color: 0,
    align: 'center',
    lineStep,
    maxLines,
  })

  const buttons = getConfirmDialogButtons(renderer, dialog)
  for (const btn of buttons) {
    drawButton(renderer, btn)
    const isFocused =
      (dialog.focusedButton === 'cancel' && btn.id === 'confirm_dialog_cancel') ||
      (dialog.focusedButton === 'confirm' && btn.id === 'confirm_dialog_accept')
    if (isFocused) {
      renderer.ctx.save()
      renderer.ctx.fillStyle = 'rgba(230, 195, 115, 0.14)'
      renderer.ctx.fillRect(btn.x, btn.y, btn.w, btn.h)
      renderer.ctx.strokeStyle = '#e6c373'
      renderer.ctx.lineWidth = 1.5
      renderer.ctx.strokeRect(btn.x - 1, btn.y - 1, btn.w + 2, btn.h + 2)
      renderer.ctx.restore()
    }
  }
}

export function isSinglePlayerDifficultyDialogOpen(renderer: FrontendRendererContext): boolean {
  return renderer.state.singlePlayerDifficultyDialogOpen === true && renderer.state.stage === 'char_select'
}

/**
 * "SELECT DIFFICULTY" dialog buttons (`D2Launch.dll` `0x6fa62ea0..0x6fa62f00`): NORMAL / NIGHTMARE / HELL on
 * `WideButtonBlank`; HELL stays disabled until the character has unlocked it (`0x6fa4a849..0x6fa4a862`).
 */
export function getSinglePlayerDifficultyButtons(renderer: FrontendRendererContext): UiButtonDef[] {
  const selected = renderer.state.roster[renderer.state.selectedSlotIndex]
  return SINGLE_PLAYER_DIFFICULTY_DIALOG_113C.buttons.map((b) => ({
    id: `sp_difficulty_${b.difficulty}`,
    x: b.x,
    y: b.y,
    w: b.w,
    h: b.h,
    sprite: 'btn-wide.png',
    label: renderer.requireStr(b.tblId, b.difficulty),
    disabled: !isDifficultyUnlocked(selected, b.difficulty),
    onClick: () => {
      handleChooseSinglePlayerDifficulty(renderer, b.difficulty)
    },
  }))
}

/**
 * `char_select` `OK` / double-click / Enter (`D2Launch.dll` `0x6fa4dec0`): in Single Player a character that
 * has unlocked Nightmare first gets the "SELECT DIFFICULTY" dialog; everything else enters directly.
 */
export function confirmCharSelect(renderer: FrontendRendererContext): void {
  if (openSinglePlayerDifficultyDialog(renderer.state)) return
  enterWithSelectedCharacter(renderer)
}

export function handleChooseSinglePlayerDifficulty(renderer: FrontendRendererContext, difficulty: GameDifficulty): void {
  if (!chooseSinglePlayerDifficulty(renderer.state, difficulty)) return
  enterWithSelectedCharacter(renderer)
}

function enterWithSelectedCharacter(renderer: FrontendRendererContext): void {
  if (renderer.asyncHandlers?.onSelectCharacter) {
    void renderer.asyncHandlers.onSelectCharacter(renderer.state)
  } else if (confirmCharacterSelect(renderer.state) && renderer.state.playMode === 'single') {
    renderer.onEnterDoorLoading?.(renderer.state)
  }
}

export function renderSinglePlayerDifficultyDialog(renderer: FrontendRendererContext): void {
  const layout = SINGLE_PLAYER_DIFFICULTY_DIALOG_113C
  const frameImg = renderer.images.get('difficulty-levels.png')
  if (frameImg) {
    renderer.ctx.drawImage(frameImg, layout.frame.x, layout.frame.y)
  }
  renderer.drawBitmapText(
    renderer.requireStr(layout.title.tblId, 'selectDifficultyTitle'),
    layout.title.x + Math.floor(layout.title.w / 2),
    layout.title.y + Math.floor(layout.title.h / 2),
    { font: 'font24', color: layout.title.color, align: 'center', vAlign: 'middle' },
  )
  for (const btn of getSinglePlayerDifficultyButtons(renderer)) {
    drawButton(renderer, btn)
  }
}
