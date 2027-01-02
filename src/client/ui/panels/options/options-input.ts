import type {
  AutomapFadeMode,
  ControlsButtonId,
  EscapeMenuScreen,
  EscapeMenuSettingsPatch,
  NpcSpeechMode,
  WorldPanelsContext,
} from '../../world-panels-context.ts'
import {
  assignKeyBinding,
  clearKeyBindingSlot,
  cloneKeyBindings,
  CONTROL_ACTION_DEFINITIONS,
  createDefaultKeyBindings,
  DEFAULT_CONTRAST_113C,
  DEFAULT_GAMMA_113C,
  normalizeKeyEventToBindingCode,
  VALID_VIEWPORT_RESOLUTIONS,
  type ViewportResolution,
} from '../../../settings/client-settings.ts'
import {
  CONTRAST_SLIDER_STEPS_113C,
  GAMMA_SLIDER_STEPS_113C,
  contrastFromSliderStep113c,
  gammaFromSliderStep113c,
  sliderStepFromContrast113c,
  sliderStepFromGamma113c,
} from '../../../../common/gfx/gamma-contrast-113c.ts'
import {
  type OptionsSubmenuRowLayout,
  CONTROLS_VISIBLE_ROWS,
  resolveEscapeMenuSettings,
  applyEscapeMenuSettingsPatch,
  computeOptionsSubmenuLayout,
  computeControlsMenuLayout,
} from './options-layout.ts'

export function cycleViewportResolution(
  current: ViewportResolution,
  direction: 1 | -1,
): ViewportResolution {
  const idx = VALID_VIEWPORT_RESOLUTIONS.indexOf(current)
  const baseIdx = idx >= 0 ? idx : 0
  const nextIdx =
    (baseIdx + direction + VALID_VIEWPORT_RESOLUTIONS.length) %
    VALID_VIEWPORT_RESOLUTIONS.length
  return VALID_VIEWPORT_RESOLUTIONS[nextIdx]!
}

const VALID_NPC_SPEECH_MODES: readonly NpcSpeechMode[] = [
  'audioAndText',
  'audioOnly',
  'textOnly',
]

export function cycleNpcSpeechMode(
  current: NpcSpeechMode,
  direction: 1 | -1,
): NpcSpeechMode {
  const idx = VALID_NPC_SPEECH_MODES.indexOf(current)
  const baseIdx = idx >= 0 ? idx : 0
  const nextIdx =
    (baseIdx + direction + VALID_NPC_SPEECH_MODES.length) %
    VALID_NPC_SPEECH_MODES.length
  return VALID_NPC_SPEECH_MODES[nextIdx]!
}

const VALID_AUTOMAP_FADE_MODES: readonly AutomapFadeMode[] = ['no', 'center', 'yes']

export function cycleAutomapFadeMode(
  current: AutomapFadeMode,
  direction: 1 | -1,
): AutomapFadeMode {
  const idx = VALID_AUTOMAP_FADE_MODES.indexOf(current)
  const baseIdx = idx >= 0 ? idx : 0
  const nextIdx =
    (baseIdx + direction + VALID_AUTOMAP_FADE_MODES.length) %
    VALID_AUTOMAP_FADE_MODES.length
  return VALID_AUTOMAP_FADE_MODES[nextIdx]!
}

function isEscapeSubmenuRowSkipped(
  hud: WorldPanelsContext,
  row: OptionsSubmenuRowLayout | undefined,
): boolean {
  if (!row) return false
  return (
    row.type === -1 ||
    row.disabled === true ||
    (row.expansionOnly === true && hud.gameExpansion === false) ||
    row.rowY === 0
  )
}

export function enterEscapeMenuScreen(
  hud: WorldPanelsContext,
  screen: EscapeMenuScreen,
  defaultSelectedIndex = 0,
): void {
  hud.escapeMenuScreen = screen
  const safeDefault = Number.isFinite(defaultSelectedIndex) ? Math.trunc(defaultSelectedIndex) : 0
  let initialIndex = safeDefault
  if (screen === 'options' || screen === 'sound' || screen === 'automap' || screen === 'video') {
    const layout = computeOptionsSubmenuLayout(
      screen,
      800,
      600,
      safeDefault,
      0,
      resolveEscapeMenuSettings(hud),
    )
    const count = layout.rows.length
    if (count > 0) {
      const start = ((safeDefault % count) + count) % count
      for (let offset = 0; offset < count; offset += 1) {
        const candidate = (start + offset) % count
        if (!isEscapeSubmenuRowSkipped(hud, layout.rows[candidate])) {
          initialIndex = candidate
          break
        }
      }
    }
  }
  hud.optionsSubmenuSelectedIndex = initialIndex
  hud.soundDraggingSlider = false
  hud.controlsAwaitingBinding = false
  hud.controlsPressedButtonId = null
  if (screen === 'controls') {
    const snap = resolveEscapeMenuSettings(hud)
    hud.controlsDraftBindings = cloneKeyBindings(snap.keyBindings)
    hud.controlsScrollOffset = 0
    hud.controlsSelectedRow = 0
    hud.controlsSelectedCol = 'primary'
  }
}

/**
 * Steps back one level in the Escape / Options menu hierarchy.
 * Returns `true` if still inside an Escape menu screen, or `false` if the Escape menu was closed.
 */
export function navigateEscapeMenuBack(hud: WorldPanelsContext): boolean {
  if (!hud.escapeMenuOpen) return false
  if (hud.escapeMenuScreen === 'controls') {
    if (hud.controlsAwaitingBinding) {
      hud.controlsAwaitingBinding = false
      return true
    }
    hud.controlsDraftBindings = null
    enterEscapeMenuScreen(hud, 'options', 3)
    return true
  }
  if (hud.escapeMenuScreen === 'sound') {
    enterEscapeMenuScreen(hud, 'options', 0)
    return true
  }
  if (hud.escapeMenuScreen === 'video') {
    enterEscapeMenuScreen(hud, 'options', 1)
    return true
  }
  if (hud.escapeMenuScreen === 'automap') {
    enterEscapeMenuScreen(hud, 'options', 2)
    return true
  }
  if (hud.escapeMenuScreen === 'options') {
    enterEscapeMenuScreen(hud, 'main', 0)
    hud.escapeMenuSelectedIndex = 0
    return true
  }
  hud.escapeMenuOpen = false
  hud.escapeMenuScreen = 'main'
  return false
}

export function getEscapeSubmenuRowCount(screen: EscapeMenuScreen): number {
  switch (screen) {
    case 'main':
      return 3
    case 'options':
      return 5
    case 'sound':
      return 5
    case 'automap':
      return 6
    case 'video':
      return 6
    case 'controls':
      return CONTROL_ACTION_DEFINITIONS.length
  }
}

export function moveEscapeSubmenuSelection(hud: WorldPanelsContext, delta: -1 | 1): number {
  const screen = hud.escapeMenuScreen
  if (screen === 'controls') {
    if (hud.controlsAwaitingBinding) return hud.controlsSelectedRow
    const total = CONTROL_ACTION_DEFINITIONS.length
    const nextRow = Math.max(0, Math.min(total - 1, hud.controlsSelectedRow + delta))
    hud.controlsSelectedRow = nextRow
    if (nextRow < hud.controlsScrollOffset) {
      hud.controlsScrollOffset = nextRow
    } else if (nextRow >= hud.controlsScrollOffset + CONTROLS_VISIBLE_ROWS) {
      hud.controlsScrollOffset = nextRow - CONTROLS_VISIBLE_ROWS + 1
    }
    return nextRow
  }
  const count = getEscapeSubmenuRowCount(screen)
  if (count <= 0) return 0
  // D2Client.dll 0x6FB14EE0 / 0x6FB14F50: loop past non-selectable headers (`type == -1`),
  // Classic-hidden expansion rows, and disabled rows (`!pfnIsEnabled()`, e.g. muted volume sliders).
  const settings = resolveEscapeMenuSettings(hud)
  const layout =
    screen === 'options' || screen === 'sound' || screen === 'automap' || screen === 'video'
      ? computeOptionsSubmenuLayout(screen, 800, 600, hud.optionsSubmenuSelectedIndex, 0, settings)
      : null
  let next = hud.optionsSubmenuSelectedIndex
  for (let attempt = 0; attempt < count; attempt += 1) {
    next = (next + delta + count) % count
    const row = layout?.rows[next]
    if (!row) break
    if (!isEscapeSubmenuRowSkipped(hud, row)) break
  }
  hud.optionsSubmenuSelectedIndex = next
  return next
}

export function adjustEscapeSubmenuHorizontal(hud: WorldPanelsContext, direction: -1 | 1): boolean {
  const screen = hud.escapeMenuScreen
  const snap = resolveEscapeMenuSettings(hud)
  if (screen === 'options' || screen === 'sound' || screen === 'automap' || screen === 'video') {
    const layout = computeOptionsSubmenuLayout(
      screen,
      800,
      600,
      hud.optionsSubmenuSelectedIndex,
      0,
      snap,
    )
    const activeRow = layout.rows[hud.optionsSubmenuSelectedIndex]
    if (isEscapeSubmenuRowSkipped(hud, activeRow)) {
      return false
    }
  }

  if (screen === 'sound') {
    const idx = hud.optionsSubmenuSelectedIndex
    if (idx === 0) {
      // 21-step (5% per step) sound volume slider
      const currentStep = Math.round(snap.masterVolume * 20)
      const nextStep = Math.max(0, Math.min(20, currentStep + direction))
      const nextVolume = Number((nextStep / 20).toFixed(2))
      const patch: EscapeMenuSettingsPatch =
        nextVolume > 0 && snap.audioMuted
          ? { masterVolume: nextVolume, audioMuted: false }
          : { masterVolume: nextVolume }
      applyEscapeMenuSettingsPatch(hud, patch)
      return true
    }
    if (idx === 1) {
      // 21-step (5% per step) music volume slider
      const currentStep = Math.round((snap.musicVolume ?? snap.masterVolume) * 20)
      const nextStep = Math.max(0, Math.min(20, currentStep + direction))
      const nextVolume = Number((nextStep / 20).toFixed(2))
      applyEscapeMenuSettingsPatch(hud, { musicVolume: nextVolume })
      return true
    }
    if (idx === 2) {
      applyEscapeMenuSettingsPatch(hud, {
        npcSpeech: cycleNpcSpeechMode(snap.npcSpeech ?? 'audioAndText', direction),
      })
      return true
    }
    if (idx === 3) {
      applyEscapeMenuSettingsPatch(hud, { audioMuted: !snap.audioMuted })
      return true
    }
    return false
  }

  if (screen === 'automap') {
    const idx = hud.optionsSubmenuSelectedIndex
    if (idx === 0) {
      applyEscapeMenuSettingsPatch(hud, {
        automapSize: (snap.automapSize ?? 'full') === 'mini' ? 'full' : 'mini',
      })
      hud.onAutomapOptionChanged?.('automapSize')
      return true
    }
    if (idx === 1) {
      applyEscapeMenuSettingsPatch(hud, {
        automapFade: cycleAutomapFadeMode(snap.automapFade ?? 'no', direction),
      })
      hud.onAutomapOptionChanged?.('automapFade')
      return true
    }
    if (idx === 2) {
      applyEscapeMenuSettingsPatch(hud, { automapCenter: !(snap.automapCenter ?? true) })
      hud.onAutomapOptionChanged?.('automapCenter')
      return true
    }
    if (idx === 3) {
      applyEscapeMenuSettingsPatch(hud, { automapParty: !(snap.automapParty ?? true) })
      hud.onAutomapOptionChanged?.('automapParty')
      return true
    }
    if (idx === 4) {
      applyEscapeMenuSettingsPatch(hud, { automapNames: !(snap.automapNames ?? true) })
      hud.onAutomapOptionChanged?.('automapNames')
      return true
    }
    return false
  }

  if (screen === 'video') {
    const idx = hud.optionsSubmenuSelectedIndex
    if (idx === 0) {
      hud.escapeMenuFallbackSettings.fullscreenActive = !snap.fullscreenActive
      hud.onToggleEscapeMenuFullscreen?.()
      return true
    }
    if (idx === 1) {
      const nextRes = cycleViewportResolution(snap.viewport, direction)
      applyEscapeMenuSettingsPatch(hud, { viewport: nextRes })
      return true
    }
    if (idx === 2) {
      const order: readonly (0 | 30 | 60)[] = [60, 30, 0]
      const curIdx = order.indexOf(snap.worldRenderFps)
      const nextFps = order[(curIdx + (direction < 0 ? -1 : 1) + order.length) % order.length]!
      applyEscapeMenuSettingsPatch(hud, { worldRenderFps: nextFps })
      return true
    }
    if (idx === 3) {
      // D2Client.dll 0x6FB14150: 21-step Gamma slider (55..255, step 10, default 155 -> step 10)
      const currentStep = sliderStepFromGamma113c(snap.gamma ?? DEFAULT_GAMMA_113C)
      const nextStep = Math.max(0, Math.min(20, currentStep + direction))
      applyEscapeMenuSettingsPatch(hud, { gamma: gammaFromSliderStep113c(nextStep) })
      return true
    }
    if (idx === 4) {
      // D2Client.dll 0x6FB14110 & .data 0x6FB99AB0+0x120 = 0x64: 100-step Contrast slider (0..99 -> 0..100).
      const currentStep = sliderStepFromContrast113c(snap.contrast ?? DEFAULT_CONTRAST_113C)
      const nextStep = Math.max(0, Math.min(CONTRAST_SLIDER_STEPS_113C - 1, currentStep + direction))
      applyEscapeMenuSettingsPatch(hud, { contrast: contrastFromSliderStep113c(nextStep) })
      return true
    }
    return false
  }

  if (screen === 'controls') {
    if (hud.controlsAwaitingBinding) return true
    hud.controlsSelectedCol = hud.controlsSelectedCol === 'primary' ? 'secondary' : 'primary'
    return true
  }

  return false
}

export function activateEscapeSubmenuRow(
  hud: WorldPanelsContext,
  rowIndex = hud.optionsSubmenuSelectedIndex,
): string | null {
  const screen = hud.escapeMenuScreen
  const snap = resolveEscapeMenuSettings(hud)
  if (screen === 'options' || screen === 'sound' || screen === 'automap' || screen === 'video') {
    const layout = computeOptionsSubmenuLayout(screen, 800, 600, rowIndex, 0, snap)
    const targetRow = layout.rows[rowIndex]
    if (isEscapeSubmenuRowSkipped(hud, targetRow)) {
      return null
    }
  }

  if (screen === 'options') {
    hud.optionsSubmenuSelectedIndex = rowIndex
    if (rowIndex === 0) {
      enterEscapeMenuScreen(hud, 'sound', 0)
      return 'soundOptions'
    }
    if (rowIndex === 1) {
      enterEscapeMenuScreen(hud, 'video', 0)
      return 'videoOptions'
    }
    if (rowIndex === 2) {
      enterEscapeMenuScreen(hud, 'automap', 0)
      return 'automapOptions'
    }
    if (rowIndex === 3) {
      enterEscapeMenuScreen(hud, 'controls', 0)
      return 'configureControls'
    }
    if (rowIndex === 4) {
      enterEscapeMenuScreen(hud, 'main', 0)
      hud.escapeMenuSelectedIndex = 0
      return 'previousMenu'
    }
    return null
  }

  if (screen === 'sound') {
    hud.optionsSubmenuSelectedIndex = rowIndex
    if (rowIndex === 0) {
      return 'soundVolume'
    }
    if (rowIndex === 1) {
      return 'musicVolume'
    }
    if (rowIndex === 2) {
      applyEscapeMenuSettingsPatch(hud, {
        npcSpeech: cycleNpcSpeechMode(snap.npcSpeech ?? 'audioAndText', 1),
      })
      return 'npcSpeech'
    }
    if (rowIndex === 3) {
      applyEscapeMenuSettingsPatch(hud, { audioMuted: !snap.audioMuted })
      return 'muteSound'
    }
    if (rowIndex === 4) {
      enterEscapeMenuScreen(hud, 'options', 0)
      return 'previousMenu'
    }
    return null
  }

  if (screen === 'automap') {
    hud.optionsSubmenuSelectedIndex = rowIndex
    if (rowIndex === 0) {
      applyEscapeMenuSettingsPatch(hud, {
        automapSize: (snap.automapSize ?? 'full') === 'mini' ? 'full' : 'mini',
      })
      hud.onAutomapOptionChanged?.('automapSize')
      return 'automapSize'
    }
    if (rowIndex === 1) {
      applyEscapeMenuSettingsPatch(hud, {
        automapFade: cycleAutomapFadeMode(snap.automapFade ?? 'no', 1),
      })
      hud.onAutomapOptionChanged?.('automapFade')
      return 'automapFade'
    }
    if (rowIndex === 2) {
      applyEscapeMenuSettingsPatch(hud, { automapCenter: !(snap.automapCenter ?? true) })
      hud.onAutomapOptionChanged?.('automapCenter')
      return 'automapCenter'
    }
    if (rowIndex === 3) {
      applyEscapeMenuSettingsPatch(hud, { automapParty: !(snap.automapParty ?? true) })
      hud.onAutomapOptionChanged?.('automapParty')
      return 'automapParty'
    }
    if (rowIndex === 4) {
      applyEscapeMenuSettingsPatch(hud, { automapNames: !(snap.automapNames ?? true) })
      hud.onAutomapOptionChanged?.('automapNames')
      return 'automapNames'
    }
    if (rowIndex === 5) {
      enterEscapeMenuScreen(hud, 'options', 2)
      return 'previousMenu'
    }
    return null
  }

  if (screen === 'video') {
    hud.optionsSubmenuSelectedIndex = rowIndex
    if (rowIndex === 0) {
      hud.escapeMenuFallbackSettings.fullscreenActive = !snap.fullscreenActive
      hud.onToggleEscapeMenuFullscreen?.()
      return 'displayMode'
    }
    if (rowIndex === 1) {
      const nextRes = cycleViewportResolution(snap.viewport, 1)
      applyEscapeMenuSettingsPatch(hud, { viewport: nextRes })
      return 'resolution'
    }
    if (rowIndex === 2) {
      const nextFps: 0 | 30 | 60 = snap.worldRenderFps === 60 ? 30 : snap.worldRenderFps === 30 ? 0 : 60
      applyEscapeMenuSettingsPatch(hud, { worldRenderFps: nextFps })
      return 'frameRate'
    }
    if (rowIndex === 3) {
      return 'gamma'
    }
    if (rowIndex === 4) {
      return 'contrast'
    }
    if (rowIndex === 5) {
      enterEscapeMenuScreen(hud, 'options', 1)
      return 'previousMenu'
    }
    return null
  }

  if (screen === 'controls') {
    hud.controlsAwaitingBinding = true
    return 'awaitingBinding'
  }

  return null
}

function updateSoundVolumeFromSliderX(
  hud: WorldPanelsContext,
  logicalX: number,
  sliderLeft: number,
  sliderWidth: number,
  rowId: 'soundVolume' | 'musicVolume' | 'gamma' | 'contrast' = 'soundVolume',
): void {
  const ratio = Math.max(0, Math.min(1, (logicalX - sliderLeft) / Math.max(1, sliderWidth)))
  if (rowId === 'gamma') {
    const step = Math.round(ratio * (GAMMA_SLIDER_STEPS_113C - 1))
    applyEscapeMenuSettingsPatch(hud, { gamma: gammaFromSliderStep113c(step) })
    return
  }
  if (rowId === 'contrast') {
    // D2Client.dll 0x6FB14110: Contrast uses 100 steps (0..99)
    const step = Math.round(ratio * (CONTRAST_SLIDER_STEPS_113C - 1))
    applyEscapeMenuSettingsPatch(hud, { contrast: contrastFromSliderStep113c(step) })
    return
  }
  const step = Math.round(ratio * 20)
  const nextVolume = Number((step / 20).toFixed(2))
  if (rowId === 'musicVolume') {
    applyEscapeMenuSettingsPatch(hud, { musicVolume: nextVolume })
    return
  }
  const snap = resolveEscapeMenuSettings(hud)
  const patch: EscapeMenuSettingsPatch =
    nextVolume > 0 && snap.audioMuted
      ? { masterVolume: nextVolume, audioMuted: false }
      : { masterVolume: nextVolume }
  applyEscapeMenuSettingsPatch(hud, patch)
}

export function handleEscapeSubmenuMouseMove(
  hud: WorldPanelsContext,
  logicalX: number,
  logicalY: number,
  hudWidth = 800,
  hudHeight = 600,
): boolean {
  const screen = hud.escapeMenuScreen
  if ((screen === 'sound' || screen === 'video') && hud.soundDraggingSlider) {
    const layout = computeOptionsSubmenuLayout(
      screen,
      hudWidth,
      hudHeight,
      hud.optionsSubmenuSelectedIndex,
      0,
      resolveEscapeMenuSettings(hud),
    )
    const dragRowId = hud.soundDraggingRowId ?? 'soundVolume'
    const sliderRow = layout.rows.find((r) => r.id === dragRowId) ?? layout.rows[0]
    if (sliderRow?.sliderBounds) {
      updateSoundVolumeFromSliderX(
        hud,
        logicalX,
        sliderRow.sliderBounds.left,
        sliderRow.sliderBounds.width,
        dragRowId,
      )
      return true
    }
  }

  if (
    screen === 'options' ||
    screen === 'sound' ||
    screen === 'automap' ||
    screen === 'video'
  ) {
    const layout = computeOptionsSubmenuLayout(
      screen,
      hudWidth,
      hudHeight,
      hud.optionsSubmenuSelectedIndex,
      0,
      resolveEscapeMenuSettings(hud),
    )
    // D2Client.dll 0x6FB14080 (`EscMenu_HitTestRow`): hit-tests purely by Y across the screen width
    // (no horizontal X clamp), skipping row.rowY == 0, type == -1, expansion-only Classic rows, and disabled rows.
    const numItems = layout.rows.length
    const topBound = layout.topY
    const botBound = layout.topY + layout.totalHeight
    if (logicalY > topBound && logicalY < botBound) {
      let matched: OptionsSubmenuRowLayout | null = null
      for (const r of layout.rows) {
        if (r.rowY === 0 || (r.expansionOnly && hud.gameExpansion === false)) continue
        if (logicalY >= r.rowY + numItems) {
          matched = r
        }
      }
      if (matched && matched.type !== -1 && !matched.disabled) {
        if (hud.optionsSubmenuSelectedIndex !== matched.index) {
          hud.optionsSubmenuSelectedIndex = matched.index
        }
        return true
      }
    }
    return false
  }

  if (screen === 'controls') {
    const layout = computeControlsMenuLayout(
      hudWidth,
      hudHeight,
      hud.controlsScrollOffset,
      hud.controlsDraftBindings ?? resolveEscapeMenuSettings(hud).keyBindings,
    )
    const inBox =
      logicalX >= layout.boxLeft &&
      logicalX <= layout.boxLeft + layout.boxWidth &&
      logicalY >= layout.boxTop &&
      logicalY <= layout.boxTop + layout.boxHeight
    const inBtn = layout.buttons.some(
      (b) =>
        logicalX >= b.x &&
        logicalX < b.x + b.width &&
        logicalY >= b.y &&
        logicalY < b.y + b.height,
    )
    return inBox || inBtn
  }

  return false
}

export function handleEscapeSubmenuMouseDown(
  hud: WorldPanelsContext,
  logicalX: number,
  logicalY: number,
  hudWidth = 800,
  hudHeight = 600,
): string | null {
  const screen = hud.escapeMenuScreen
  if (
    screen === 'options' ||
    screen === 'sound' ||
    screen === 'automap' ||
    screen === 'video'
  ) {
    const settings = resolveEscapeMenuSettings(hud)
    const layout = computeOptionsSubmenuLayout(
      screen,
      hudWidth,
      hudHeight,
      hud.optionsSubmenuSelectedIndex,
      0,
      settings,
    )
    // D2Client.dll 0x6FB14080 (`EscMenu_HitTestRow`): Y-only hit test across full screen width,
    // rejecting type == -1, disabled rows, and skipped Classic expansion-only rows.
    const numItems = layout.rows.length
    const topBound = layout.topY
    const botBound = layout.topY + layout.totalHeight
    let row: OptionsSubmenuRowLayout | null = null
    if (logicalY > topBound && logicalY < botBound) {
      for (const candidate of layout.rows) {
        if (candidate.rowY === 0 || (candidate.expansionOnly && hud.gameExpansion === false)) continue
        if (logicalY >= candidate.rowY + numItems) {
          row = candidate
        }
      }
    }
    if (row && row.type !== -1 && !row.disabled) {
      hud.optionsSubmenuSelectedIndex = row.index
      if (
        ((screen === 'sound' && (row.id === 'soundVolume' || row.id === 'musicVolume')) ||
          (screen === 'video' && (row.id === 'gamma' || row.id === 'contrast'))) &&
        row.sliderBounds
      ) {
        const sb = row.sliderBounds
        if (logicalX >= sb.left - 12 && logicalX <= sb.right + 12) {
          hud.soundDraggingSlider = true
          hud.soundDraggingRowId = row.id as 'soundVolume' | 'musicVolume' | 'gamma' | 'contrast'
          updateSoundVolumeFromSliderX(
            hud,
            logicalX,
            sb.left,
            sb.width,
            row.id as 'soundVolume' | 'musicVolume' | 'gamma' | 'contrast',
          )
          return row.id
        }
      }
      return activateEscapeSubmenuRow(hud, row.index)
    }
    return null
  }

  if (screen === 'controls') {
    if (hud.controlsAwaitingBinding) {
      hud.controlsAwaitingBinding = false
      return 'cancelCapture'
    }
    const bindings = hud.controlsDraftBindings ?? resolveEscapeMenuSettings(hud).keyBindings
    const layout = computeControlsMenuLayout(
      hudWidth,
      hudHeight,
      hud.controlsScrollOffset,
      bindings,
    )

    // 1. Check bottom buttons
    for (const btn of layout.buttons) {
      if (
        logicalX >= btn.x &&
        logicalX < btn.x + btn.width &&
        logicalY >= btn.y &&
        logicalY < btn.y + btn.height
      ) {
        hud.controlsPressedButtonId = btn.id
        return `press:${btn.id}`
      }
    }

    // 2. Check scrollbar
    const sb = layout.scrollbar
    if (
      logicalX >= sb.x &&
      logicalX <= sb.x + sb.width &&
      logicalY >= sb.y &&
      logicalY <= sb.y + sb.height
    ) {
      if (logicalY <= sb.upButtonBottom) {
        hud.controlsScrollOffset = Math.max(0, hud.controlsScrollOffset - 1)
        return 'scrollUp'
      }
      if (logicalY >= sb.downButtonTop) {
        hud.controlsScrollOffset = Math.min(sb.maxScroll, hud.controlsScrollOffset + 1)
        return 'scrollDown'
      }
      const ratio = Math.max(
        0,
        Math.min(1, (logicalY - sb.trackTop) / Math.max(1, sb.trackBottom - sb.trackTop)),
      )
      hud.controlsScrollOffset = Math.round(ratio * sb.maxScroll)
      return 'scrollTrack'
    }

    // 3. Check rows
    for (const row of layout.rows) {
      if (
        logicalX >= layout.listLeft &&
        logicalX <= layout.listRight &&
        logicalY >= row.rowTop &&
        logicalY < row.rowBottom
      ) {
        const col: 'primary' | 'secondary' =
          logicalX >= layout.secondaryColLeft ? 'secondary' : 'primary'
        const sameSelection =
          hud.controlsSelectedRow === row.actionIndex && hud.controlsSelectedCol === col
        hud.controlsSelectedRow = row.actionIndex
        hud.controlsSelectedCol = col
        if (sameSelection || logicalX >= layout.primaryColLeft) {
          hud.controlsAwaitingBinding = true
          return 'awaitingBinding'
        }
        return 'selectRow'
      }
    }
  }

  return null
}

export function handleEscapeSubmenuMouseUp(
  hud: WorldPanelsContext,
  logicalX: number,
  logicalY: number,
  hudWidth = 800,
  hudHeight = 600,
): string | null {
  if (hud.soundDraggingSlider) {
    hud.soundDraggingSlider = false
    return 'releaseSlider'
  }
  if (hud.escapeMenuScreen === 'controls' && hud.controlsPressedButtonId) {
    const pressedId = hud.controlsPressedButtonId
    hud.controlsPressedButtonId = null
    const bindings = hud.controlsDraftBindings ?? resolveEscapeMenuSettings(hud).keyBindings
    const layout = computeControlsMenuLayout(
      hudWidth,
      hudHeight,
      hud.controlsScrollOffset,
      bindings,
    )
    const btn = layout.buttons.find((b) => b.id === pressedId)
    if (
      btn &&
      logicalX >= btn.x &&
      logicalX < btn.x + btn.width &&
      logicalY >= btn.y &&
      logicalY < btn.y + btn.height
    ) {
      return executeControlsButtonAction(hud, pressedId)
    }
  }
  return null
}

export function executeControlsButtonAction(
  hud: WorldPanelsContext,
  buttonId: ControlsButtonId,
): string {
  if (buttonId === 'default') {
    hud.controlsDraftBindings = createDefaultKeyBindings()
    hud.controlsAwaitingBinding = false
    return 'default'
  }
  if (buttonId === 'accept') {
    if (hud.controlsDraftBindings) {
      applyEscapeMenuSettingsPatch(hud, { keyBindings: hud.controlsDraftBindings })
    }
    hud.controlsDraftBindings = null
    enterEscapeMenuScreen(hud, 'options', 3)
    return 'accept'
  }
  // cancel
  hud.controlsDraftBindings = null
  enterEscapeMenuScreen(hud, 'options', 3)
  return 'cancel'
}

export function handleEscapeSubmenuWheel(hud: WorldPanelsContext, deltaY: number): boolean {
  if (!hud.escapeMenuOpen || hud.escapeMenuScreen !== 'controls') return false
  if (deltaY === 0) return true
  const maxScroll = Math.max(0, CONTROL_ACTION_DEFINITIONS.length - CONTROLS_VISIBLE_ROWS)
  const step = deltaY > 0 ? 1 : -1
  hud.controlsScrollOffset = Math.max(0, Math.min(maxScroll, hud.controlsScrollOffset + step))
  return true
}

export function handleEscapeSubmenuKeyDown(
  hud: WorldPanelsContext,
  event: {
    code?: string | undefined
    key?: string | undefined
    preventDefault?: (() => void) | undefined
  },
): boolean {
  if (!hud.escapeMenuOpen || hud.escapeMenuScreen === 'main') return false
  const key = event.key ?? ''
  const code = event.code ?? ''

  // 1. Key capture inside Configure Controls
  if (hud.escapeMenuScreen === 'controls' && hud.controlsAwaitingBinding) {
    event.preventDefault?.()
    if (key === 'Escape' || code === 'Escape') {
      hud.controlsAwaitingBinding = false
      return true
    }
    const def = CONTROL_ACTION_DEFINITIONS[hud.controlsSelectedRow]
    if (!def) {
      hud.controlsAwaitingBinding = false
      return true
    }
    const draft =
      hud.controlsDraftBindings ??
      cloneKeyBindings(resolveEscapeMenuSettings(hud).keyBindings)
    if (key === 'Backspace' || key === 'Delete' || code === 'Backspace' || code === 'Delete') {
      hud.controlsDraftBindings = clearKeyBindingSlot(draft, def.id, hud.controlsSelectedCol)
      hud.controlsAwaitingBinding = false
      return true
    }
    const normCode = normalizeKeyEventToBindingCode(event)
    if (normCode) {
      hud.controlsDraftBindings = assignKeyBinding(
        draft,
        def.id,
        hud.controlsSelectedCol,
        normCode,
      )
      hud.controlsAwaitingBinding = false
    }
    return true
  }

  // 2. Escape navigates back one level
  if (key === 'Escape' || code === 'Escape') {
    event.preventDefault?.()
    navigateEscapeMenuBack(hud)
    return true
  }

  // 3. Up / Down navigation
  if (key === 'ArrowUp' || code === 'ArrowUp') {
    event.preventDefault?.()
    moveEscapeSubmenuSelection(hud, -1)
    return true
  }
  if (key === 'ArrowDown' || code === 'ArrowDown') {
    event.preventDefault?.()
    moveEscapeSubmenuSelection(hud, 1)
    return true
  }

  // 4. Left / Right adjustment
  if (key === 'ArrowLeft' || code === 'ArrowLeft') {
    event.preventDefault?.()
    adjustEscapeSubmenuHorizontal(hud, -1)
    return true
  }
  if (key === 'ArrowRight' || code === 'ArrowRight') {
    event.preventDefault?.()
    adjustEscapeSubmenuHorizontal(hud, 1)
    return true
  }

  // 5. Delete / Backspace on selected slot in Configure Controls (even when not awaiting capture)
  if (
    hud.escapeMenuScreen === 'controls' &&
    (key === 'Backspace' || key === 'Delete' || code === 'Backspace' || code === 'Delete')
  ) {
    event.preventDefault?.()
    const def = CONTROL_ACTION_DEFINITIONS[hud.controlsSelectedRow]
    if (def) {
      const draft =
        hud.controlsDraftBindings ??
        cloneKeyBindings(resolveEscapeMenuSettings(hud).keyBindings)
      hud.controlsDraftBindings = clearKeyBindingSlot(draft, def.id, hud.controlsSelectedCol)
    }
    return true
  }

  // 6. Enter / Space activates row or begins key capture
  if (key === 'Enter' || key === ' ' || code === 'Enter' || code === 'NumpadEnter' || code === 'Space') {
    event.preventDefault?.()
    activateEscapeSubmenuRow(hud, hud.optionsSubmenuSelectedIndex)
    return true
  }

  return true
}
