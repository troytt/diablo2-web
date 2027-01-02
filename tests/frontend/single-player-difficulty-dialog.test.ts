import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  SINGLE_PLAYER_DIFFICULTY_DIALOG_113C,
  chooseSinglePlayerDifficulty,
  closeSinglePlayerDifficultyDialog,
  createInitialFlowState,
  enterCharCreate,
  openSinglePlayerDifficultyDialog,
  resolveStringByTblId,
  selectCampfireClass,
  submitCharacterCreate,
  type BnetFlowState,
} from '../../src/client/frontend/flow-state.ts'
import {
  FrontendRenderer,
  STATIC_UI_IMAGES,
  type FrontendManifest,
} from '../../src/client/frontend/frontend-renderer.ts'

/** Single Player `char_select` with one Expansion Paladin at the given 5-bit progression. */
function singlePlayerCharSelect(progression: number, isExpansion = true): BnetFlowState {
  const state = createInitialFlowState()
  enterCharCreate(state)
  selectCampfireClass(state, 'pa')
  state.charName = 'TTO'
  submitCharacterCreate(state)
  expect(state.stage).toBe('char_select')
  state.playMode = 'single'
  state.singlePlayerEnabled = true
  state.roster[0]!.progression = progression
  state.roster[0]!.isExpansion = isExpansion
  // Locally created characters carry an explicit `maxDifficulty: 'normal'`; derive it from progression instead.
  state.roster[0]!.maxDifficulty = undefined
  return state
}

function makeRenderer(state: BnetFlowState): {
  renderer: FrontendRenderer
  onSelectCharacter: ReturnType<typeof vi.fn>
} {
  const fakeCanvas = {
    getContext: () => ({ imageSmoothingEnabled: false }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement
  const renderer = new FrontendRenderer(fakeCanvas, state)
  // Same baked manifest the other front-end renderer tests use (`npm run bake -- frontend-ui`).
  const manifestPath = join(process.cwd(), 'public', 'ui', 'frontend', 'manifest.json')
  ;(renderer as unknown as { manifest: FrontendManifest }).manifest = JSON.parse(
    readFileSync(manifestPath, 'utf8'),
  ) as FrontendManifest
  const onSelectCharacter = vi.fn()
  renderer.setAsyncHandlers({ onSelectCharacter })
  return { renderer, onSelectCharacter }
}

function click(renderer: FrontendRenderer, x: number, y: number): void {
  renderer.handleMouseDown(x, y)
  renderer.handleMouseUp(x, y)
}

function key(renderer: FrontendRenderer, k: string): void {
  renderer.handleKeyDown({ key: k, repeat: false, preventDefault: () => {} } as unknown as KeyboardEvent)
}

/** `char_select` OK button (`D2Launch.dll` `0x6fa62d80`: x=627, y_bottom=572, 128x35; drawn by the port at 639,538). */
const OK = { x: 700, y: 555 }

describe('Single Player SELECT DIFFICULTY dialog (D2Launch.dll 0x6fa4dec0 / 0x6fa4a700)', () => {
  it('matches the D2Launch.dll control table 0x6fa62ea0..0x6fa62f60 (bottom-anchored records)', () => {
    const d = SINGLE_PLAYER_DIFFICULTY_DIALOG_113C
    // 0x6fa62f60: image (237, 400) 326x200 -> top 200
    expect(d.frame).toEqual({ x: 237, y: 400 - 200, w: 326, h: 200 })
    // 0x6fa62f30: text (264, 260) 272x35, .tbl 10019 with line colour 7 (0x6fa4a78c)
    expect(d.title).toEqual({ x: 264, y: 260 - 35, w: 272, h: 35, tblId: 10019, color: 7 })
    // 0x6fa62ea0 / 0x6fa62ed0 / 0x6fa62f00: buttons (264, 297 / 340 / 383) 272x35, VK 82 / 78 / 72
    expect(d.buttons).toEqual([
      { difficulty: 'normal', x: 264, y: 297 - 35, w: 272, h: 35, tblId: 10018, hotkey: 'r' },
      { difficulty: 'nightmare', x: 264, y: 340 - 35, w: 272, h: 35, tblId: 10017, hotkey: 'n' },
      { difficulty: 'hell', x: 264, y: 383 - 35, w: 272, h: 35, tblId: 10016, hotkey: 'h' },
    ])
    expect(d.buttons.map((b) => b.hotkey.toUpperCase().charCodeAt(0))).toEqual([82, 78, 72])
    expect(STATIC_UI_IMAGES).toContain('difficulty-levels.png')
  })

  it('resolves patchstring.tbl 10016..10019 from the canonical D2Launch tables', () => {
    expect(resolveStringByTblId(undefined, 10019)).toBe('SELECT DIFFICULTY')
    expect(resolveStringByTblId(undefined, 10018)).toBe('NORMAL')
    expect(resolveStringByTblId(undefined, 10017)).toBe('NIGHTMARE')
    expect(resolveStringByTblId(undefined, 10016)).toBe('HELL')
  })

  it('opens only for characters that unlocked Nightmare: progression >= 5 (Expansion) / >= 4 (Classic)', () => {
    for (const [progression, isExpansion, opens] of [
      [0, true, false],
      [4, true, false],
      [5, true, true],
      [15, true, true],
      [3, false, false],
      [4, false, true],
      [12, false, true],
    ] as const) {
      const state = singlePlayerCharSelect(progression, isExpansion)
      // 0x6fa4def0 always resets the difficulty to Normal before deciding.
      state.difficulty = 'hell'
      expect(openSinglePlayerDifficultyDialog(state), `prog=${progression} exp=${isExpansion}`).toBe(opens)
      expect(state.singlePlayerDifficultyDialogOpen).toBe(opens)
      expect(state.difficulty).toBe('normal')
    }
  })

  it('never opens on Battle.net (difficulty is chosen in the Create Game panel there)', () => {
    const state = singlePlayerCharSelect(10)
    state.playMode = 'bnet'
    state.difficulty = 'nightmare'
    expect(openSinglePlayerDifficultyDialog(state)).toBe(false)
    expect(state.singlePlayerDifficultyDialogOpen).toBe(false)
    expect(state.difficulty).toBe('nightmare')
  })

  it('gates HELL on progression >= 10 (Expansion) / >= 8 (Classic) per 0x6fa4a849..0x6fa4a862', () => {
    for (const [progression, isExpansion, hell] of [
      [5, true, false],
      [9, true, false],
      [10, true, true],
      [4, false, false],
      [7, false, false],
      [8, false, true],
    ] as const) {
      const state = singlePlayerCharSelect(progression, isExpansion)
      expect(openSinglePlayerDifficultyDialog(state)).toBe(true)
      expect(chooseSinglePlayerDifficulty(state, 'hell'), `prog=${progression} exp=${isExpansion}`).toBe(hell)
      expect(state.singlePlayerDifficultyDialogOpen).toBe(!hell)
      expect(state.difficulty).toBe(hell ? 'hell' : 'normal')
      if (!hell) {
        expect(chooseSinglePlayerDifficulty(state, 'nightmare')).toBe(true)
        expect(state.difficulty).toBe('nightmare')
        expect(state.singlePlayerDifficultyDialogOpen).toBe(false)
      }
    }
  })

  it('rejects a choice while the dialog is closed and closes without starting on Escape', () => {
    const state = singlePlayerCharSelect(10)
    expect(chooseSinglePlayerDifficulty(state, 'nightmare')).toBe(false)
    expect(state.difficulty).toBe('normal')
    expect(openSinglePlayerDifficultyDialog(state)).toBe(true)
    closeSinglePlayerDifficultyDialog(state)
    expect(state.singlePlayerDifficultyDialogOpen).toBe(false)
    expect(state.stage).toBe('char_select')
    expect(chooseSinglePlayerDifficulty(state, 'hell')).toBe(false)
  })

  it('enters Normal directly from OK for a character that has not finished Normal', () => {
    const state = singlePlayerCharSelect(4)
    state.difficulty = 'nightmare'
    const { renderer, onSelectCharacter } = makeRenderer(state)
    click(renderer, OK.x, OK.y)
    expect(state.singlePlayerDifficultyDialogOpen).toBe(false)
    expect(state.difficulty).toBe('normal')
    expect(onSelectCharacter).toHaveBeenCalledTimes(1)
  })

  it('OK opens the dialog, which is modal, and a button click starts the game in that difficulty', () => {
    const state = singlePlayerCharSelect(5)
    const { renderer, onSelectCharacter } = makeRenderer(state)
    click(renderer, OK.x, OK.y)
    expect(state.singlePlayerDifficultyDialogOpen).toBe(true)
    expect(onSelectCharacter).not.toHaveBeenCalled()
    expect(renderer.getActiveButtons().map((b) => [b.id, b.label, b.disabled])).toEqual([
      ['sp_difficulty_normal', 'NORMAL', false],
      ['sp_difficulty_nightmare', 'NIGHTMARE', false],
      ['sp_difficulty_hell', 'HELL', true],
    ])

    // Underlying char_select controls (OK, EXIT at 33..161 x 538..573) are inert while the dialog is open.
    click(renderer, OK.x, OK.y)
    click(renderer, 90, 555)
    key(renderer, 'Enter')
    expect(state.stage).toBe('char_select')
    expect(state.singlePlayerDifficultyDialogOpen).toBe(true)
    expect(onSelectCharacter).not.toHaveBeenCalled()

    // Disabled HELL (264..536 x 348..383) and its hotkey do nothing.
    click(renderer, 400, 365)
    key(renderer, 'h')
    expect(state.singlePlayerDifficultyDialogOpen).toBe(true)
    expect(onSelectCharacter).not.toHaveBeenCalled()

    // NIGHTMARE (264..536 x 305..340)
    click(renderer, 400, 322)
    expect(state.singlePlayerDifficultyDialogOpen).toBe(false)
    expect(state.difficulty).toBe('nightmare')
    expect(onSelectCharacter).toHaveBeenCalledTimes(1)
  })

  it('supports the R / N / H hotkeys, Escape, and re-opening via Enter and double-click', () => {
    const state = singlePlayerCharSelect(10)
    const { renderer, onSelectCharacter } = makeRenderer(state)

    key(renderer, 'Enter')
    expect(state.singlePlayerDifficultyDialogOpen).toBe(true)
    key(renderer, 'Escape')
    expect(state.singlePlayerDifficultyDialogOpen).toBe(false)
    expect(state.stage).toBe('char_select')
    expect(onSelectCharacter).not.toHaveBeenCalled()

    // Double-click on the first character slot (37..309 x 85..178) runs the same OK handler (0x6fa4e1f3).
    renderer.handleMouseDown(100, 120, 1000)
    renderer.handleMouseUp(100, 120, 1000)
    renderer.handleMouseDown(100, 120, 1200)
    renderer.handleMouseUp(100, 120, 1200)
    expect(state.singlePlayerDifficultyDialogOpen).toBe(true)
    key(renderer, 'H')
    expect(state.difficulty).toBe('hell')
    expect(onSelectCharacter).toHaveBeenCalledTimes(1)

    for (const [k, difficulty] of [
      ['r', 'normal'],
      ['n', 'nightmare'],
    ] as const) {
      state.stage = 'char_select'
      key(renderer, 'Enter')
      expect(state.singlePlayerDifficultyDialogOpen).toBe(true)
      key(renderer, k)
      expect(state.difficulty).toBe(difficulty)
      expect(state.singlePlayerDifficultyDialogOpen).toBe(false)
    }
    expect(onSelectCharacter).toHaveBeenCalledTimes(3)
  })
})
