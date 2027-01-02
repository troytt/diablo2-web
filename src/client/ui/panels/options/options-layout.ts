import type {
  AutomapFadeMode,
  AutomapSizeMode,
  ControlsButtonId,
  EscapeMenuSettingsPatch,
  EscapeMenuSettingsSnapshot,
  NpcSpeechMode,
  WorldPanelsContext,
} from '../../world-panels-context.ts'
import { getLang } from '../../../i18n/lang.ts'
import {
  cloneKeyBindings,
  CONTROL_ACTION_DEFINITIONS,
  DEFAULT_AUDIO_MUTED,
  DEFAULT_CONTRAST_113C,
  DEFAULT_GAMMA_113C,
  DEFAULT_KEY_BINDINGS,
  DEFAULT_MASTER_VOLUME,
  DEFAULT_MUSIC_VOLUME as DEFAULT_MUSIC_VOLUME_113C,
  DEFAULT_VIEWPORT_RESOLUTION,
  formatKeyBindingCode,
  type ControlActionId,
  type KeyBindingsConfig,
} from '../../../settings/client-settings.ts'
import {
  CONTRAST_SLIDER_STEPS_113C,
  GAMMA_SLIDER_STEPS_113C,
  normalizeContrast113c,
  normalizeGamma113c,
  sliderStepFromContrast113c,
  sliderStepFromGamma113c,
} from '../../../../common/gfx/gamma-contrast-113c.ts'
import {
  ESCAPE_MENU_PENTSPIN_FRAMES,
  ESCAPE_MENU_PENTSPIN_INTERVAL_MS,
  ESCAPE_MENU_PENTSPIN_MAX_WIDTH,
  type EscapeMenuPentPlacement,
} from '../panel-layout-constants.ts'

export type OptionsMainRowId =
  | 'soundOptions'
  | 'videoOptions'
  | 'automapOptions'
  | 'configureControls'
  | 'previousMenu'

export type SoundOptionsRowId =
  | 'soundVolume'
  | 'musicVolume'
  | 'npcSpeech'
  | 'muteSound'
  | 'previousMenu'

export type VideoOptionsRowId =
  | 'displayMode'
  | 'resolution'
  | 'frameRate'
  | 'gamma'
  | 'contrast'
  | 'previousMenu'

export const DEFAULT_MUSIC_VOLUME = DEFAULT_MUSIC_VOLUME_113C

export const DEFAULT_NPC_SPEECH_MODE: NpcSpeechMode = 'audioAndText'

export const DEFAULT_AUTOMAP_SIZE_MODE: AutomapSizeMode = 'full'

export const DEFAULT_AUTOMAP_FADE_MODE: AutomapFadeMode = 'yes'

export interface OptionsSubmenuRowLayout {
  readonly index: number
  readonly id: string
  readonly label: string
  readonly valueText?: string | undefined
  readonly centered: boolean
  readonly rowY: number
  readonly rowHeight: number
  readonly hitMinX: number
  readonly hitMaxX: number
  readonly hitMinY: number
  readonly hitMaxY: number
  /** `D2Client.dll 0x6FB140EE` / `0x6FB14F81`: `-1` marks non-selectable headers. */
  readonly type?: number | undefined
  /** `D2Client.dll 0x6FB140F3` / `0x6FB14F86` / `0x6FB15321`: `pfnIsEnabled() == 0` disables selection/hover and renders at 50% alpha. */
  readonly disabled?: boolean | undefined
  /** `D2Client.dll 0x6FB15230` (`[row + 0x04] != 0`): expansion-only row skipped in Classic mode. */
  readonly expansionOnly?: boolean | undefined
  readonly sliderBounds?: {
    readonly left: number
    readonly right: number
    readonly top: number
    readonly bottom: number
    readonly width: number
    readonly stepIndex: number // 0..(steps-1)
    readonly steps?: number | undefined // 21 for Gamma/Sound/Music, 100 for Contrast (`0x6FB99AB0+0x120 = 0x64`)
  } | undefined
}

export interface OptionsSubmenuLayout {
  readonly screen: 'options' | 'sound' | 'video' | 'automap'
  readonly titleText?: string | undefined
  readonly titleY?: number | undefined
  readonly centerX: number
  readonly topY: number
  readonly rowStepY: number
  readonly totalHeight: number
  readonly selectedIndex: number
  readonly rows: readonly OptionsSubmenuRowLayout[]
  readonly leftPent: EscapeMenuPentPlacement
  readonly rightPent: EscapeMenuPentPlacement
}

export const CONTROLS_VISIBLE_ROWS = 14

export const CONTROLS_ROW_HEIGHT = 22

export const CONTROLS_BOX_WIDTH = 554

export const CONTROLS_BOX_HEIGHT = 350

export const CONTROLS_BUTTON_WIDTH = 128

export const CONTROLS_BUTTON_HEIGHT = 35

export interface ControlsRowLayout {
  readonly visibleIndex: number
  readonly actionIndex: number
  readonly actionId: ControlActionId
  readonly label: string
  readonly primaryCode: string | null
  readonly secondaryCode: string | null
  readonly primaryText: string
  readonly secondaryText: string
  readonly rowTop: number
  readonly rowBottom: number
  readonly primaryMinX: number
  readonly primaryMaxX: number
  readonly secondaryMinX: number
  readonly secondaryMaxX: number
}

export interface ControlsButtonLayout {
  readonly id: ControlsButtonId
  readonly label: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface ControlsMenuLayout {
  readonly centerX: number
  readonly boxLeft: number
  readonly boxTop: number
  readonly boxWidth: number
  readonly boxHeight: number
  readonly headerY: number
  readonly listTop: number
  readonly listBottom: number
  readonly listLeft: number
  readonly listRight: number
  readonly primaryColLeft: number
  readonly primaryColRight: number
  readonly secondaryColLeft: number
  readonly secondaryColRight: number
  readonly scrollbar: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly upButtonBottom: number
    readonly downButtonTop: number
    readonly trackTop: number
    readonly trackBottom: number
    readonly thumbY: number
    readonly maxScroll: number
  }
  readonly rows: readonly ControlsRowLayout[]
  readonly buttons: readonly [ControlsButtonLayout, ControlsButtonLayout, ControlsButtonLayout]
}

function computePentPlacements(
  centerX: number,
  pentBaselineY: number,
  nowMs: number,
  halfSpan = 249,
): { leftPent: EscapeMenuPentPlacement; rightPent: EscapeMenuPentPlacement } {
  const spinFrame = Math.floor(Math.max(0, nowMs) / ESCAPE_MENU_PENTSPIN_INTERVAL_MS) & 7
  const leftFrameIndex = (8 - spinFrame) & 7
  const rightFrameIndex = spinFrame
  const leftFrame = ESCAPE_MENU_PENTSPIN_FRAMES[leftFrameIndex]!
  const rightFrame = ESCAPE_MENU_PENTSPIN_FRAMES[rightFrameIndex]!

  const leftAnchorX = centerX - ESCAPE_MENU_PENTSPIN_MAX_WIDTH - halfSpan
  const rightAnchorX = centerX + halfSpan

  return {
    leftPent: {
      frameIndex: leftFrameIndex,
      frame: leftFrame,
      anchorX: leftAnchorX,
      baselineY: pentBaselineY,
      x: leftAnchorX + leftFrame.offsetX,
      y: pentBaselineY - leftFrame.h + leftFrame.offsetY,
    },
    rightPent: {
      frameIndex: rightFrameIndex,
      frame: rightFrame,
      anchorX: rightAnchorX,
      baselineY: pentBaselineY,
      x: rightAnchorX + rightFrame.offsetX,
      y: pentBaselineY - rightFrame.h + rightFrame.offsetY,
    },
  }
}

export function resolveEscapeMenuSettings(hud: WorldPanelsContext): EscapeMenuSettingsSnapshot {
  const fallback = hud.escapeMenuFallbackSettings
  const external = hud.getEscapeMenuSettings?.() ?? {}
  return {
    masterVolume:
      typeof external.masterVolume === 'number' && Number.isFinite(external.masterVolume)
        ? Math.max(0, Math.min(1, external.masterVolume))
        : fallback.masterVolume,
    musicVolume:
      typeof external.musicVolume === 'number' && Number.isFinite(external.musicVolume)
        ? Math.max(0, Math.min(1, external.musicVolume))
        : (fallback.musicVolume ?? DEFAULT_MUSIC_VOLUME),
    npcSpeech: external.npcSpeech ?? fallback.npcSpeech ?? DEFAULT_NPC_SPEECH_MODE,
    audioMuted:
      typeof external.audioMuted === 'boolean' ? external.audioMuted : fallback.audioMuted,
    viewport: external.viewport ?? fallback.viewport,
    worldRenderFps:
      external.worldRenderFps === 0 || external.worldRenderFps === 30 || external.worldRenderFps === 60
        ? external.worldRenderFps
        : fallback.worldRenderFps,
    gamma: normalizeGamma113c(external.gamma ?? fallback.gamma ?? DEFAULT_GAMMA_113C),
    contrast: normalizeContrast113c(external.contrast ?? fallback.contrast ?? DEFAULT_CONTRAST_113C),
    keyBindings: external.keyBindings ?? fallback.keyBindings,
    fullscreenActive:
      typeof external.fullscreenActive === 'boolean'
        ? external.fullscreenActive
        : fallback.fullscreenActive,
    fullscreenSupported:
      typeof external.fullscreenSupported === 'boolean'
        ? external.fullscreenSupported
        : fallback.fullscreenSupported,
    automapSize: external.automapSize ?? fallback.automapSize ?? DEFAULT_AUTOMAP_SIZE_MODE,
    automapFade: external.automapFade ?? fallback.automapFade ?? DEFAULT_AUTOMAP_FADE_MODE,
    automapCenter:
      typeof external.automapCenter === 'boolean'
        ? external.automapCenter
        : (fallback.automapCenter ?? true),
    automapParty:
      typeof external.automapParty === 'boolean'
        ? external.automapParty
        : (fallback.automapParty ?? true),
    automapNames:
      typeof external.automapNames === 'boolean'
        ? external.automapNames
        : (fallback.automapNames ?? true),
  }
}

export function applyEscapeMenuSettingsPatch(
  hud: WorldPanelsContext,
  patch: EscapeMenuSettingsPatch,
): void {
  if (patch.masterVolume !== undefined) {
    hud.escapeMenuFallbackSettings.masterVolume = Math.max(0, Math.min(1, patch.masterVolume))
  }
  if (patch.musicVolume !== undefined) {
    hud.escapeMenuFallbackSettings.musicVolume = Math.max(0, Math.min(1, patch.musicVolume))
  }
  if (patch.npcSpeech !== undefined) {
    hud.escapeMenuFallbackSettings.npcSpeech = patch.npcSpeech
  }
  if (patch.audioMuted !== undefined) {
    hud.escapeMenuFallbackSettings.audioMuted = patch.audioMuted
  }
  if (patch.viewport !== undefined) {
    hud.escapeMenuFallbackSettings.viewport = patch.viewport
  }
  if (patch.worldRenderFps !== undefined) {
    hud.escapeMenuFallbackSettings.worldRenderFps = patch.worldRenderFps
  }
  if (patch.gamma !== undefined) {
    hud.escapeMenuFallbackSettings.gamma = normalizeGamma113c(patch.gamma)
  }
  if (patch.contrast !== undefined) {
    hud.escapeMenuFallbackSettings.contrast = normalizeContrast113c(patch.contrast)
  }
  if (patch.keyBindings !== undefined) {
    hud.escapeMenuFallbackSettings.keyBindings = cloneKeyBindings(patch.keyBindings)
  }
  if (patch.automapSize !== undefined) {
    hud.escapeMenuFallbackSettings.automapSize = patch.automapSize
    hud.onAutomapOptionChanged?.('automapSize')
  }
  if (patch.automapFade !== undefined) {
    hud.escapeMenuFallbackSettings.automapFade = patch.automapFade
    hud.onAutomapOptionChanged?.('automapFade')
  }
  if (patch.automapCenter !== undefined) {
    hud.escapeMenuFallbackSettings.automapCenter = patch.automapCenter
    hud.onAutomapOptionChanged?.('automapCenter')
  }
  if (patch.automapParty !== undefined) {
    hud.escapeMenuFallbackSettings.automapParty = patch.automapParty
    hud.onAutomapOptionChanged?.('automapParty')
  }
  if (patch.automapNames !== undefined) {
    hud.escapeMenuFallbackSettings.automapNames = patch.automapNames
    hud.onAutomapOptionChanged?.('automapNames')
  }
  hud.onUpdateEscapeMenuSettings?.(patch)
}

export function computeOptionsSubmenuLayout(
  screen: 'options' | 'sound' | 'video' | 'automap',
  hudWidth = 800,
  hudHeight = 600,
  selectedIndex = 0,
  nowMs = 0,
  settings?: EscapeMenuSettingsSnapshot,
  locale: 'en' | 'zh' = getLang(),
): OptionsSubmenuLayout {
  const isEn = locale === 'en'
  const centerX = Math.trunc(hudWidth / 2)
  const snap: EscapeMenuSettingsSnapshot = settings ?? {
    masterVolume: DEFAULT_MASTER_VOLUME,
    musicVolume: DEFAULT_MUSIC_VOLUME,
    npcSpeech: DEFAULT_NPC_SPEECH_MODE,
    audioMuted: DEFAULT_AUDIO_MUTED,
    viewport: DEFAULT_VIEWPORT_RESOLUTION,
    worldRenderFps: 60,
    keyBindings: DEFAULT_KEY_BINDINGS,
    fullscreenActive: false,
    fullscreenSupported: true,
    automapSize: DEFAULT_AUTOMAP_SIZE_MODE,
    automapFade: DEFAULT_AUTOMAP_FADE_MODE,
    automapCenter: true,
    automapParty: true,
    automapNames: true,
  }

  if (screen === 'options') {
    const rowDefs: readonly { id: OptionsMainRowId; label: string }[] = [
      { id: 'soundOptions', label: isEn ? 'SOUND OPTIONS' : '音效選項' },
      { id: 'videoOptions', label: isEn ? 'VIDEO OPTIONS' : '影像選項' },
      { id: 'automapOptions', label: isEn ? 'AUTOMAP OPTIONS' : '自動地圖選項' },
      { id: 'configureControls', label: isEn ? 'CONFIGURE CONTROLS' : '設定控制項' },
      { id: 'previousMenu', label: isEn ? 'PREVIOUS MENU' : '上一個選單' },
    ]
    const rowStepY = 50
    const totalHeight = rowDefs.length * rowStepY
    const topY = Math.trunc((hudHeight - 80) / 2) - Math.trunc(totalHeight / 2)
    const clampedSel = Math.max(0, Math.min(rowDefs.length - 1, selectedIndex))

    const rows: OptionsSubmenuRowLayout[] = rowDefs.map((def, idx) => {
      const rowY = topY + idx * rowStepY
      return {
        index: idx,
        id: def.id,
        label: def.label,
        centered: true,
        rowY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: rowY,
        hitMaxY: rowY + rowStepY,
      }
    })

    const pentBaselineY = topY + clampedSel * rowStepY + 51
    const { leftPent, rightPent } = computePentPlacements(centerX, pentBaselineY, nowMs, 249)

    return {
      screen,
      centerX,
      topY,
      rowStepY,
      totalHeight,
      selectedIndex: clampedSel,
      rows,
      leftPent,
      rightPent,
    }
  }

  if (screen === 'sound') {
    const rowStepY = 44
    const rowCount = 5
    const totalHeight = rowCount * rowStepY
    const topY = Math.trunc((hudHeight - 80) / 2) - Math.trunc(totalHeight / 2) + 12
    const clampedSel = Math.max(0, Math.min(rowCount - 1, selectedIndex))
    const stepIndex = Math.round(Math.max(0, Math.min(1, snap.masterVolume)) * 20)
    const pct = Math.round(Math.max(0, Math.min(1, snap.masterVolume)) * 100)
    const musicVol = snap.musicVolume ?? DEFAULT_MUSIC_VOLUME
    const musicStepIndex = Math.round(Math.max(0, Math.min(1, musicVol)) * 20)
    const musicPct = Math.round(Math.max(0, Math.min(1, musicVol)) * 100)
    const npcSpeech = snap.npcSpeech ?? DEFAULT_NPC_SPEECH_MODE
    const npcSpeechText =
      npcSpeech === 'audioOnly'
        ? isEn
          ? 'AUDIO ONLY'
          : '僅語音'
        : npcSpeech === 'textOnly'
          ? isEn
            ? 'TEXT ONLY'
            : '僅文字'
          : isEn
            ? 'AUDIO AND TEXT'
            : '語音與文字'
    const sliderLeft = centerX - 59
    const sliderWidth = 288
    const sliderRight = sliderLeft + sliderWidth

    const rows: OptionsSubmenuRowLayout[] = [
      {
        index: 0,
        id: 'soundVolume',
        label: isEn ? 'SOUND' : '音效音量',
        valueText: `${pct}%`,
        centered: false,
        rowY: topY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY,
        hitMaxY: topY + rowStepY,
        disabled: Boolean(snap.audioMuted),
        sliderBounds: {
          left: sliderLeft,
          right: sliderRight,
          top: topY + 6,
          bottom: topY + rowStepY - 6,
          width: sliderWidth,
          stepIndex,
          steps: 21,
        },
      },
      {
        index: 1,
        id: 'musicVolume',
        label: isEn ? 'MUSIC' : '音樂音量',
        valueText: `${musicPct}%`,
        centered: false,
        rowY: topY + rowStepY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY + rowStepY,
        hitMaxY: topY + 2 * rowStepY,
        disabled: Boolean(snap.audioMuted),
        sliderBounds: {
          left: sliderLeft,
          right: sliderRight,
          top: topY + rowStepY + 6,
          bottom: topY + 2 * rowStepY - 6,
          width: sliderWidth,
          stepIndex: musicStepIndex,
          steps: 21,
        },
      },
      {
        index: 2,
        id: 'npcSpeech',
        label: isEn ? 'NPC SPEECH' : 'NPC 語音',
        valueText: npcSpeechText,
        centered: false,
        rowY: topY + 2 * rowStepY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY + 2 * rowStepY,
        hitMaxY: topY + 3 * rowStepY,
      },
      {
        index: 3,
        id: 'muteSound',
        label: isEn ? 'MUTE SOUND' : '靜音',
        valueText: snap.audioMuted ? (isEn ? 'ON' : '開') : (isEn ? 'OFF' : '關'),
        centered: false,
        rowY: topY + 3 * rowStepY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY + 3 * rowStepY,
        hitMaxY: topY + 4 * rowStepY,
      },
      {
        index: 4,
        id: 'previousMenu',
        label: isEn ? 'PREVIOUS MENU' : '上一個選單',
        centered: true,
        rowY: topY + 4 * rowStepY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY + 4 * rowStepY,
        hitMaxY: topY + 5 * rowStepY,
      },
    ]

    const pentBaselineY = topY + clampedSel * rowStepY + 48
    const { leftPent, rightPent } = computePentPlacements(centerX, pentBaselineY, nowMs, 249)

    return {
      screen,
      titleText: isEn ? 'SOUND OPTIONS' : '音效選項',
      titleY: topY - 54,
      centerX,
      topY,
      rowStepY,
      totalHeight,
      selectedIndex: clampedSel,
      rows,
      leftPent,
      rightPent,
    }
  }

  if (screen === 'automap') {
    const rowStepY = 42
    const rowCount = 6
    const totalHeight = rowCount * rowStepY
    const topY = Math.trunc((hudHeight - 80) / 2) - Math.trunc(totalHeight / 2) + 12
    const clampedSel = Math.max(0, Math.min(rowCount - 1, selectedIndex))
    const amSize = snap.automapSize ?? DEFAULT_AUTOMAP_SIZE_MODE
    const amFade = snap.automapFade ?? DEFAULT_AUTOMAP_FADE_MODE
    const amCenter = snap.automapCenter ?? true
    const amParty = snap.automapParty ?? true
    const amNames = snap.automapNames ?? true
    const fadeText =
      amFade === 'no'
        ? isEn
          ? 'NO'
          : '否'
        : amFade === 'center'
          ? isEn
            ? 'CENTER'
            : '置中'
          : isEn
            ? 'YES'
            : '是'

    const rows: OptionsSubmenuRowLayout[] = [
      {
        index: 0,
        id: 'automapSize',
        label: isEn ? 'AUTOMAP SIZE' : '自動地圖大小',
        valueText: amSize === 'mini' ? (isEn ? 'MINI MAP' : '迷你地圖') : (isEn ? 'FULL SCREEN' : '全螢幕'),
        centered: false,
        rowY: topY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY,
        hitMaxY: topY + rowStepY,
      },
      {
        index: 1,
        id: 'automapFade',
        label: isEn ? 'FADE' : '淡化',
        valueText: fadeText,
        centered: false,
        rowY: topY + rowStepY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY + rowStepY,
        hitMaxY: topY + 2 * rowStepY,
      },
      {
        index: 2,
        id: 'automapCenter',
        label: isEn ? 'CENTER WHEN CLEARED' : '清除時置中',
        valueText: amCenter ? (isEn ? 'YES' : '是') : (isEn ? 'NO' : '否'),
        centered: false,
        rowY: topY + 2 * rowStepY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY + 2 * rowStepY,
        hitMaxY: topY + 3 * rowStepY,
      },
      {
        index: 3,
        id: 'automapParty',
        label: isEn ? 'SHOW PARTY' : '顯示隊伍',
        valueText: amParty ? (isEn ? 'YES' : '是') : (isEn ? 'NO' : '否'),
        centered: false,
        rowY: topY + 3 * rowStepY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY + 3 * rowStepY,
        hitMaxY: topY + 4 * rowStepY,
      },
      {
        index: 4,
        id: 'automapNames',
        label: isEn ? 'SHOW NAMES' : '顯示名稱',
        valueText: amNames ? (isEn ? 'YES' : '是') : (isEn ? 'NO' : '否'),
        centered: false,
        rowY: topY + 4 * rowStepY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY + 4 * rowStepY,
        hitMaxY: topY + 5 * rowStepY,
      },
      {
        index: 5,
        id: 'previousMenu',
        label: isEn ? 'PREVIOUS MENU' : '上一個選單',
        centered: true,
        rowY: topY + 5 * rowStepY,
        rowHeight: rowStepY,
        hitMinX: centerX - 260,
        hitMaxX: centerX + 260,
        hitMinY: topY + 5 * rowStepY,
        hitMaxY: topY + 6 * rowStepY,
      },
    ]

    const pentBaselineY = topY + clampedSel * rowStepY + 46
    const { leftPent, rightPent } = computePentPlacements(centerX, pentBaselineY, nowMs, 249)

    return {
      screen,
      titleText: isEn ? 'AUTOMAP OPTIONS' : '自動地圖選項',
      titleY: topY - 54,
      centerX,
      topY,
      rowStepY,
      totalHeight,
      selectedIndex: clampedSel,
      rows,
      leftPent,
      rightPent,
    }
  }

  // screen === 'video'
  const rowStepY = 44
  const rowCount = 6
  const totalHeight = rowCount * rowStepY
  const topY = Math.trunc((hudHeight - 80) / 2) - Math.trunc(totalHeight / 2) + 12
  const clampedSel = Math.max(0, Math.min(rowCount - 1, selectedIndex))
  const gammaVal = normalizeGamma113c(snap.gamma ?? DEFAULT_GAMMA_113C)
  const gammaStep = sliderStepFromGamma113c(gammaVal)
  const contrastVal = normalizeContrast113c(snap.contrast ?? DEFAULT_CONTRAST_113C)
  const contrastStep = sliderStepFromContrast113c(contrastVal)
  const videoSliderLeft = centerX - 59
  const videoSliderWidth = 288
  const videoSliderRight = videoSliderLeft + videoSliderWidth

  const rows: OptionsSubmenuRowLayout[] = [
    {
      index: 0,
      id: 'displayMode',
      label: isEn ? 'DISPLAY MODE' : '顯示模式',
      valueText: snap.fullscreenActive
        ? isEn
          ? 'FULLSCREEN'
          : '全螢幕'
        : isEn
          ? 'WINDOWED'
          : '視窗模式',
      centered: false,
      rowY: topY,
      rowHeight: rowStepY,
      hitMinX: centerX - 260,
      hitMaxX: centerX + 260,
      hitMinY: topY,
      hitMaxY: topY + rowStepY,
    },
    {
      index: 1,
      id: 'resolution',
      label: isEn ? 'RESOLUTION' : '解析度',
      valueText: snap.viewport,
      centered: false,
      expansionOnly: true,
      rowY: topY + rowStepY,
      rowHeight: rowStepY,
      hitMinX: centerX - 260,
      hitMaxX: centerX + 260,
      hitMinY: topY + rowStepY,
      hitMaxY: topY + 2 * rowStepY,
    },
    {
      index: 2,
      id: 'frameRate',
      label: isEn ? 'FRAME RATE' : '幀率',
      valueText: snap.worldRenderFps === 0 ? (isEn ? 'NATIVE' : '原生') : `${snap.worldRenderFps} FPS`,
      centered: false,
      rowY: topY + 2 * rowStepY,
      rowHeight: rowStepY,
      hitMinX: centerX - 260,
      hitMaxX: centerX + 260,
      hitMinY: topY + 2 * rowStepY,
      hitMaxY: topY + 3 * rowStepY,
    },
    {
      index: 3,
      id: 'gamma',
      label: isEn ? 'GAMMA' : '亮度',
      valueText: String(gammaVal),
      centered: false,
      rowY: topY + 3 * rowStepY,
      rowHeight: rowStepY,
      hitMinX: centerX - 260,
      hitMaxX: centerX + 260,
      hitMinY: topY + 3 * rowStepY,
      hitMaxY: topY + 4 * rowStepY,
      sliderBounds: {
        left: videoSliderLeft,
        right: videoSliderRight,
        top: topY + 3 * rowStepY + 6,
        bottom: topY + 4 * rowStepY - 6,
        width: videoSliderWidth,
        stepIndex: gammaStep,
        steps: GAMMA_SLIDER_STEPS_113C,
      },
    },
    {
      index: 4,
      id: 'contrast',
      label: isEn ? 'CONTRAST' : '對比度',
      valueText: `${contrastVal}%`,
      centered: false,
      rowY: topY + 4 * rowStepY,
      rowHeight: rowStepY,
      hitMinX: centerX - 260,
      hitMaxX: centerX + 260,
      hitMinY: topY + 4 * rowStepY,
      hitMaxY: topY + 5 * rowStepY,
      sliderBounds: {
        left: videoSliderLeft,
        right: videoSliderRight,
        top: topY + 4 * rowStepY + 6,
        bottom: topY + 5 * rowStepY - 6,
        width: videoSliderWidth,
        stepIndex: contrastStep,
        steps: CONTRAST_SLIDER_STEPS_113C,
      },
    },
    {
      index: 5,
      id: 'previousMenu',
      label: isEn ? 'PREVIOUS MENU' : '上一個選單',
      centered: true,
      rowY: topY + 5 * rowStepY,
      rowHeight: rowStepY,
      hitMinX: centerX - 260,
      hitMaxX: centerX + 260,
      hitMinY: topY + 5 * rowStepY,
      hitMaxY: topY + 6 * rowStepY,
    },
  ]

  const pentBaselineY = topY + clampedSel * rowStepY + 48
  const { leftPent, rightPent } = computePentPlacements(centerX, pentBaselineY, nowMs, 249)

  return {
    screen,
    titleText: isEn ? 'VIDEO OPTIONS' : '影像選項',
    titleY: topY - 54,
    centerX,
    topY,
    rowStepY,
    totalHeight,
    selectedIndex: clampedSel,
    rows,
    leftPent,
    rightPent,
  }
}

export function computeControlsMenuLayout(
  hudWidth = 800,
  hudHeight = 600,
  scrollOffset = 0,
  bindings: KeyBindingsConfig = DEFAULT_KEY_BINDINGS,
  locale: 'en' | 'zh' = getLang(),
): ControlsMenuLayout {
  const isEn = locale === 'en'
  const centerX = Math.trunc(hudWidth / 2)
  const boxWidth = CONTROLS_BOX_WIDTH
  const boxHeight = CONTROLS_BOX_HEIGHT
  const boxLeft = centerX - Math.trunc(boxWidth / 2)
  const boxTop = Math.max(20, Math.trunc((hudHeight - 80) / 2) - 195)

  const headerY = boxTop + 28
  const listTop = boxTop + 36
  const listBottom = listTop + CONTROLS_VISIBLE_ROWS * CONTROLS_ROW_HEIGHT
  const listLeft = boxLeft + 14
  const listRight = boxLeft + boxWidth - 26

  const primaryColLeft = boxLeft + 250
  const primaryColRight = boxLeft + 390
  const secondaryColLeft = boxLeft + 390
  const secondaryColRight = listRight

  const totalActions = CONTROL_ACTION_DEFINITIONS.length
  const maxScroll = Math.max(0, totalActions - CONTROLS_VISIBLE_ROWS)
  const clampedScroll = Math.max(0, Math.min(maxScroll, scrollOffset))

  const rows: ControlsRowLayout[] = []
  for (let r = 0; r < CONTROLS_VISIBLE_ROWS; r++) {
    const actionIndex = clampedScroll + r
    const def = CONTROL_ACTION_DEFINITIONS[actionIndex]
    if (!def) break
    const slot = bindings[def.id] ?? { primary: def.defaultPrimary, secondary: def.defaultSecondary }
    const rowTop = listTop + r * CONTROLS_ROW_HEIGHT
    rows.push({
      visibleIndex: r,
      actionIndex,
      actionId: def.id,
      label: isEn ? def.labelEn : def.labelZh,
      primaryCode: slot.primary,
      secondaryCode: slot.secondary,
      primaryText: formatKeyBindingCode(slot.primary, locale),
      secondaryText: formatKeyBindingCode(slot.secondary, locale),
      rowTop,
      rowBottom: rowTop + CONTROLS_ROW_HEIGHT,
      primaryMinX: primaryColLeft,
      primaryMaxX: primaryColRight,
      secondaryMinX: secondaryColLeft,
      secondaryMaxX: secondaryColRight,
    })
  }

  const scrollX = boxLeft + boxWidth - 22
  const scrollY = listTop
  const scrollH = CONTROLS_VISIBLE_ROWS * CONTROLS_ROW_HEIGHT
  const trackTop = scrollY + 13
  const trackBottom = scrollY + scrollH - 13
  const trackRange = Math.max(0, trackBottom - trackTop - 13)
  const ratio = maxScroll > 0 ? clampedScroll / maxScroll : 0
  const thumbY = Math.round(trackTop + ratio * trackRange)

  const btnY = boxTop + boxHeight + 14
  const buttons: readonly [ControlsButtonLayout, ControlsButtonLayout, ControlsButtonLayout] = [
    {
      id: 'default',
      label: isEn ? 'DEFAULT' : '預設值',
      x: boxLeft,
      y: btnY,
      width: CONTROLS_BUTTON_WIDTH,
      height: CONTROLS_BUTTON_HEIGHT,
    },
    {
      id: 'accept',
      label: isEn ? 'ACCEPT' : '接受',
      x: centerX - Math.trunc(CONTROLS_BUTTON_WIDTH / 2),
      y: btnY,
      width: CONTROLS_BUTTON_WIDTH,
      height: CONTROLS_BUTTON_HEIGHT,
    },
    {
      id: 'cancel',
      label: isEn ? 'CANCEL' : '取消',
      x: boxLeft + boxWidth - CONTROLS_BUTTON_WIDTH,
      y: btnY,
      width: CONTROLS_BUTTON_WIDTH,
      height: CONTROLS_BUTTON_HEIGHT,
    },
  ]

  return {
    centerX,
    boxLeft,
    boxTop,
    boxWidth,
    boxHeight,
    headerY,
    listTop,
    listBottom,
    listLeft,
    listRight,
    primaryColLeft,
    primaryColRight,
    secondaryColLeft,
    secondaryColRight,
    scrollbar: {
      x: scrollX,
      y: scrollY,
      width: 12,
      height: scrollH,
      upButtonBottom: scrollY + 13,
      downButtonTop: scrollY + scrollH - 13,
      trackTop,
      trackBottom,
      thumbY,
      maxScroll,
    },
    rows,
    buttons,
  }
}
