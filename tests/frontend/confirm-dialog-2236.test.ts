import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHAR_CONFIRM_DIALOG_113C,
  applyOnlineCharactersToFlowState,
  closeConfirmDialog,
  createInitialFlowState,
  enterCharCreate,
  openConvertCharacterConfirm,
  openDeleteCharacterConfirm,
  openHardcoreCreateConfirm,
  openPopupModal,
  returnToLoginAfterSessionLoss,
  selectCampfireClass,
  selectCharSelectSlot,
  setConfirmDialogFocus,
  syncConfirmDialogState,
  toggleConfirmDialogFocus,
} from '../../src/client/frontend/flow-state.ts'
import {
  FrontendRenderer,
  type FrontendManifest,
} from '../../src/client/frontend/frontend-renderer.ts'
import { setGameLang } from '../../src/client/i18n/lang.ts'

function createTestRenderer(state = createInitialFlowState()) {
  const manifestPath = join(process.cwd(), 'public', 'ui', 'frontend', 'manifest.json')
  const metricsPath = join(process.cwd(), 'public', 'ui', 'frontend', 'fonts', 'metrics.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as FrontendManifest
  const fontMetas = JSON.parse(readFileSync(metricsPath, 'utf8'))

  const drawTextCalls: string[] = []
  const strokeRectCalls: Array<[number, number, number, number]> = []
  const fakeCtx = {
    imageSmoothingEnabled: false,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    shadowBlur: 0,
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: (x: number, y: number, w: number, h: number) => {
      strokeRectCalls.push([x, y, w, h])
    },
    drawImage: () => {},
    fillText: (t: string) => {
      if (fakeCtx.fillStyle !== '#080604') {
        drawTextCalls.push(t)
      }
    },
    save: () => {},
    restore: () => {},
    beginPath: () => {},
    rect: () => {},
    clip: () => {},
  }
  const fakeCanvas = {
    width: 800,
    height: 600,
    style: {} as Record<string, string>,
    getContext: () => fakeCtx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement

  const renderer = new FrontendRenderer(fakeCanvas, state)
  renderer.manifest = manifest
  renderer.fontMetas = fontMetas
  renderer.ready = true
  // Seed dummy images so drawBitmapText & renderConfirmDialog execute full draw path
  const dummyImg = { width: 256, height: 256 } as unknown as HTMLImageElement
  for (const key of [
    'bg-char-select.png',
    'bg-char-create.png',
    'popup-okcancel.png',
    'btn-popup-small.png',
    'btn-tall.png',
    'btn-medium.png',
    'charselectbox.png',
  ]) {
    renderer.images.set(key, dummyImg)
  }
  for (const strip of Object.values(manifest.charAvatars)) {
    renderer.images.set(strip.file, dummyImg)
  }
  for (const font of ['font16', 'font24', 'font30', 'fontformal10', 'fontformal11', 'fontformal12', 'fontexocet10', 'fontridiculous']) {
    for (let c = 0; c <= 9; c++) {
      renderer.images.set(`fonts/${font}-c${c}.png`, dummyImg)
    }
  }
  return { renderer, drawTextCalls, strokeRectCalls }
}

function makeKeyEvent(key: string): KeyboardEvent {
  return {
    key,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    preventDefault: () => {},
  } as unknown as KeyboardEvent
}

function seedTwoCharacters(playMode: 'single' | 'bnet' = 'bnet') {
  const state = createInitialFlowState()
  state.playMode = playMode
  applyOnlineCharactersToFlowState(
    state,
    [
      { name: 'Aldric', charClass: 3, level: 42, expansion: false, hardcore: false, ladder: true, progression: 0 },
      { name: 'LyraHC', charClass: 1, level: 85, expansion: true, hardcore: true, ladder: false, progression: 15 },
    ],
    { stayOnCharSelect: true },
  )
  state.playMode = playMode
  return state
}

afterEach(() => {
  setGameLang(null)
})

describe('Issue #2236 — front-end irreversible confirmation dialogs (D2Launch.dll 0x6fa4a410 / 0x6fa4a590 / 0x6fa547a0)', () => {
  it('keeps deleteConfirmOpen true ONLY while delete confirmation dialog is open and resets on cancel, slot change, stage leave, roster refresh, popup modal, and session loss', () => {
    const state = seedTwoCharacters('bnet')
    expect(state.deleteConfirmOpen).toBe(false)
    expect(state.confirmDialog).toBeNull()

    // 1. Open delete confirm -> deleteConfirmOpen becomes true, default focus is cancel
    expect(openDeleteCharacterConfirm(state)).toBe(true)
    expect(state.deleteConfirmOpen).toBe(true)
    expect(state.confirmDialog).toEqual({
      kind: 'delete_character',
      targetName: 'Aldric',
      isHardcore: false,
      focusedButton: 'cancel',
    })

    // 2. Focus toggle helpers
    expect(toggleConfirmDialogFocus(state)).toBe('confirm')
    expect(state.confirmDialog?.focusedButton).toBe('confirm')
    setConfirmDialogFocus(state, 'cancel')
    expect(state.confirmDialog?.focusedButton).toBe('cancel')

    // 3. Explicit close resets deleteConfirmOpen
    closeConfirmDialog(state)
    expect(state.deleteConfirmOpen).toBe(false)
    expect(state.confirmDialog).toBeNull()

    // 4. Switching character slot resets deleteConfirmOpen
    expect(openDeleteCharacterConfirm(state)).toBe(true)
    expect(state.deleteConfirmOpen).toBe(true)
    selectCharSelectSlot(state, 1)
    expect(state.deleteConfirmOpen).toBe(false)
    expect(state.confirmDialog).toBeNull()

    // 5. External mutation of selectedSlotIndex is caught by syncConfirmDialogState
    expect(openDeleteCharacterConfirm(state)).toBe(true)
    expect(state.confirmDialog?.targetName).toBe('LyraHC')
    state.selectedSlotIndex = 0
    expect(syncConfirmDialogState(state)).toBeNull()
    expect(state.deleteConfirmOpen).toBe(false)

    // 6. Entering char_create resets deleteConfirmOpen
    expect(openDeleteCharacterConfirm(state)).toBe(true)
    enterCharCreate(state)
    expect(state.deleteConfirmOpen).toBe(false)
    expect(state.confirmDialog).toBeNull()

    // 7. Opening popupModal resets deleteConfirmOpen
    state.stage = 'char_select'
    expect(openDeleteCharacterConfirm(state)).toBe(true)
    openPopupModal(state, 'Server busy', 'char_select')
    expect(state.deleteConfirmOpen).toBe(false)
    expect(state.confirmDialog).toBeNull()
    state.popupModal = null
    state.popup = null

    // 8. Roster refresh (applyOnlineCharactersToFlowState) resets deleteConfirmOpen
    expect(openDeleteCharacterConfirm(state)).toBe(true)
    applyOnlineCharactersToFlowState(state, [
      { name: 'Aldric', charClass: 3, level: 42, expansion: false, hardcore: false, ladder: true, progression: 0 },
    ])
    expect(state.deleteConfirmOpen).toBe(false)

    // 9. Session loss resets deleteConfirmOpen
    expect(openDeleteCharacterConfirm(state)).toBe(true)
    returnToLoginAfterSessionLoss(state, 'Disconnected')
    expect(state.deleteConfirmOpen).toBe(false)
    expect(state.confirmDialog).toBeNull()
  })

  it('requires confirmation before calling onDeleteCharacter on BOTH Battle.net and Single Player paths; cancel, Escape, default Enter, and outside click preserve roster', () => {
    for (const playMode of ['single', 'bnet'] as const) {
      const state = seedTwoCharacters(playMode)
      const { renderer } = createTestRenderer(state)
      const onDelete = vi.fn()
      renderer.setAsyncHandlers({ onDeleteCharacter: onDelete })

      // Clicking Delete Character opens confirmation without calling onDeleteCharacter
      const deleteBtn = renderer.getActiveButtons().find((b) => b.id === 'char_select_delete')!
      expect(deleteBtn).toBeDefined()
      deleteBtn.onClick()
      expect(state.deleteConfirmOpen).toBe(true)
      expect(state.confirmDialog?.focusedButton).toBe('cancel')
      expect(onDelete).not.toHaveBeenCalled()
      expect(state.roster).toHaveLength(2)

      // Default focus is Cancel: pressing Enter immediately cancels and does NOT delete
      renderer.handleKeyDown(makeKeyEvent('Enter'))
      expect(state.deleteConfirmOpen).toBe(false)
      expect(onDelete).not.toHaveBeenCalled()
      expect(state.roster).toHaveLength(2)

      // Re-open -> Escape cancels without deleting
      renderer.getActiveButtons().find((b) => b.id === 'char_select_delete')!.onClick()
      expect(state.deleteConfirmOpen).toBe(true)
      renderer.handleKeyDown(makeKeyEvent('Escape'))
      expect(state.deleteConfirmOpen).toBe(false)
      expect(onDelete).not.toHaveBeenCalled()

      // Re-open -> clicking Cancel button cancels without deleting
      renderer.getActiveButtons().find((b) => b.id === 'char_select_delete')!.onClick()
      const cancelBtn = renderer.getActiveButtons().find((b) => b.id === 'confirm_dialog_cancel')!
      expect(cancelBtn).toBeDefined()
      renderer.handleMouseDown(cancelBtn.x + 10, cancelBtn.y + 10)
      renderer.handleMouseUp(cancelBtn.x + 10, cancelBtn.y + 10)
      expect(state.deleteConfirmOpen).toBe(false)
      expect(onDelete).not.toHaveBeenCalled()

      // Re-open -> clicking INSIDE dialog stone frame (not on buttons) keeps it open
      renderer.getActiveButtons().find((b) => b.id === 'char_select_delete')!.onClick()
      const f = CHAR_CONFIRM_DIALOG_113C.frame
      renderer.handleMouseDown(f.x + 20, f.y + 20)
      renderer.handleMouseUp(f.x + 20, f.y + 20)
      expect(state.deleteConfirmOpen).toBe(true)
      expect(onDelete).not.toHaveBeenCalled()

      // Clicking OUTSIDE dialog frame (backdrop) closes without changing roster or selection
      renderer.handleMouseDown(50, 50)
      renderer.handleMouseUp(50, 50)
      expect(state.deleteConfirmOpen).toBe(false)
      expect(state.selectedSlotIndex).toBe(0)
      expect(onDelete).not.toHaveBeenCalled()

      // Re-open -> moving focus to Confirm via ArrowRight + Enter triggers onDeleteCharacter
      renderer.getActiveButtons().find((b) => b.id === 'char_select_delete')!.onClick()
      renderer.handleKeyDown(makeKeyEvent('ArrowRight'))
      expect(state.confirmDialog?.focusedButton).toBe('confirm')
      renderer.handleKeyDown(makeKeyEvent('Enter'))
      expect(state.deleteConfirmOpen).toBe(false)
      expect(onDelete).toHaveBeenCalledTimes(1)
      expect(onDelete).toHaveBeenCalledWith(state, 'Aldric')

      // Re-open on slot 1 -> clicking Confirm button directly triggers onDeleteCharacter for slot 1
      selectCharSelectSlot(state, 1)
      renderer.getActiveButtons().find((b) => b.id === 'char_select_delete')!.onClick()
      const acceptBtn = renderer.getActiveButtons().find((b) => b.id === 'confirm_dialog_accept')!
      renderer.handleMouseDown(acceptBtn.x + 10, acceptBtn.y + 10)
      renderer.handleMouseUp(acceptBtn.x + 10, acceptBtn.y + 10)
      expect(state.deleteConfirmOpen).toBe(false)
      expect(onDelete).toHaveBeenCalledTimes(2)
      expect(onDelete).toHaveBeenLastCalledWith(state, 'LyraHC')
    }
  })

  it('requires confirmation before Convert to Expansion (`char_select_convert_exp`) and Hardcore creation (`char_create_ok`)', () => {
    const state = seedTwoCharacters('bnet')
    const { renderer } = createTestRenderer(state)
    const onConvert = vi.fn()
    const onCreate = vi.fn()
    renderer.setAsyncHandlers({
      onConvertCharacter: onConvert,
      onCreateCharacter: onCreate,
    })

    // Convert to Expansion on Classic char (Aldric) opens confirmation, does not set deleteConfirmOpen
    const convertBtn = renderer.getActiveButtons().find((b) => b.id === 'char_select_convert_exp')!
    expect(convertBtn.disabled).toBe(false)
    convertBtn.onClick()
    expect(state.confirmDialog?.kind).toBe('convert_expansion')
    expect(state.confirmDialog?.focusedButton).toBe('cancel')
    expect(state.deleteConfirmOpen).toBe(false)
    expect(onConvert).not.toHaveBeenCalled()

    // Confirm triggers onConvertCharacter
    renderer.getActiveButtons().find((b) => b.id === 'confirm_dialog_accept')!.onClick()
    expect(state.confirmDialog).toBeNull()
    expect(onConvert).toHaveBeenCalledTimes(1)
    expect(onConvert).toHaveBeenCalledWith(state, 'Aldric')

    // Hardcore character creation opens warning dialog before calling onCreateCharacter
    enterCharCreate(state)
    selectCampfireClass(state, 'pa')
    state.charName = 'BraveHero'
    state.isHardcore = true
    expect(openHardcoreCreateConfirm(state)).toBe(true)
    expect(state.confirmDialog?.kind).toBe('hardcore_create')
    expect(state.confirmDialog?.focusedButton).toBe('cancel')
    closeConfirmDialog(state)

    renderer.getActiveButtons().find((b) => b.id === 'char_create_ok')!.onClick()
    expect(state.confirmDialog?.kind).toBe('hardcore_create')
    expect(onCreate).not.toHaveBeenCalled()

    // Confirming Hardcore warning proceeds with character creation
    renderer.getActiveButtons().find((b) => b.id === 'confirm_dialog_accept')!.onClick()
    expect(state.confirmDialog).toBeNull()
    expect(onCreate).toHaveBeenCalledTimes(1)

    // Non-hardcore character creation proceeds immediately without extra modal
    state.isHardcore = false
    renderer.getActiveButtons().find((b) => b.id === 'char_create_ok')!.onClick()
    expect(state.confirmDialog).toBeNull()
    expect(onCreate).toHaveBeenCalledTimes(2)
  })

  it('renders single-language EN and ZH copy (zero EN/ZH mixing), displays target character name, and highlights default Cancel focus', () => {
    // English mode
    setGameLang('en')
    const stateEn = seedTwoCharacters('bnet')
    const { renderer: rEn, strokeRectCalls: strokesEn } = createTestRenderer(stateEn)
    const drawEnSpy = vi.spyOn(rEn, 'drawBitmapText')
    expect(openDeleteCharacterConfirm(stateEn)).toBe(true)
    const btnsEn = rEn.getActiveButtons()
    expect(btnsEn.map((b) => b.label)).toEqual(['CANCEL', 'DELETE'])
    expect(btnsEn.every((b) => !/[\u4e00-\u9fff]/.test(b.label ?? ''))).toBe(true)
    rEn.render(100)
    const drawnEn = drawEnSpy.mock.calls.map((c) => c[0]).join(' ')
    expect(drawnEn).toContain('Aldric')
    expect(drawnEn).toContain('Are you sure that you want to delete this character?')
    // Default focus ring drawn around Cancel button (281, 305, 96, 32)
    expect(strokesEn).toContainEqual([280, 304, 98, 34])

    // Chinese mode (Traditional Chinese in diablo2-web)
    setGameLang('zh')
    const stateZh = seedTwoCharacters('bnet')
    const { renderer: rZh, drawTextCalls: textZh } = createTestRenderer(stateZh)
    expect(openDeleteCharacterConfirm(stateZh)).toBe(true)
    const btnsZh = rZh.getActiveButtons()
    expect(btnsZh.map((b) => b.label)).toEqual(['取消', '確認刪除'])
    expect(btnsZh.every((b) => !/[A-Za-z]/.test(b.label ?? ''))).toBe(true)
    rZh.render(200)
    const combinedZh = textZh.join('')
    expect(combinedZh).toContain('你確定真的要刪除這個人物嗎')
    expect(combinedZh).toContain('取消')
    expect(combinedZh).toContain('確認刪除')

    // Convert dialog ZH button labels (single-language, no Latin)
    closeConfirmDialog(stateZh)
    expect(openConvertCharacterConfirm(stateZh)).toBe(true)
    const convertBtnsZh = rZh.getActiveButtons()
    expect(convertBtnsZh.map((b) => b.label)).toEqual(['取消', '是'])
  })
})
