/**
 * Pure type-only leaf contract for `Toolbar` and its DOM/modal/sync helpers.
 */

import type { GameLang } from '../i18n/lang.ts'
import type { ToolbarContributionSpec } from '../plugin-host/plugin-host-context.ts'
import type {
  AutomapRevealMode,
  ClientLightingPreset,
  ClientSettings,
  HudLayoutMode,
  MobileJoystickMode,
  ServerHostValidationResult,
  ViewportResolution,
} from '../settings/client-settings.ts'
import type { SettingsStore } from '../settings/settings-store.ts'
import type { ViewportProfile } from '../view/viewport-profile.ts'
import type { FullscreenController } from './fullscreen-controller.ts'

export type ToolbarConnectionPhase =
  | 'disconnected'
  | 'connecting'
  | 'bncs'
  | 'mcp'
  | 'd2gs'
  | 'local'
  | 'error'

export type ToolbarDiagnosticKind =
  | 'none'
  | 'quota_exceeded'
  | 'tls_error'
  | 'bare_ip_on_https'
  | 'invalid_host'
  | 'custom'

export interface ToolbarConnectionState {
  readonly phase: ToolbarConnectionPhase
  readonly rttMs: number | null
  readonly diagnosticKind?: ToolbarDiagnosticKind | undefined
  readonly diagnosticMessage?: string | undefined
}

export type BugReportCategory =
  | 'gameplay'
  | 'render'
  | 'network'
  | 'audio'
  | 'ui'
  | 'other'

export interface BugReportSubmission {
  readonly title: string
  readonly category: BugReportCategory
  readonly description: string
  readonly clientTimestamp: string
  readonly connection: ToolbarConnectionState
  readonly settings: ClientSettings
  readonly pageUrl?: string | undefined
  readonly userAgent?: string | undefined
  readonly gameContext?: Record<string, unknown> | undefined
}

export interface BugReportSaveResponse {
  readonly ok: boolean
  readonly id: string
  readonly savedAt?: string | undefined
  readonly file?: string | undefined
  readonly error?: string | undefined
}

export interface BugReportInput {
  readonly title?: string | undefined
  readonly category?: BugReportCategory | undefined
  readonly description?: string | undefined
}

export interface ToolbarCallbacks {
  readonly onServerHostReconnect?: ((newHost: string, prevHost: string) => void) | undefined
  readonly onLangChange?: ((lang: GameLang) => void) | undefined
  readonly onLightingChange?: ((preset: ClientLightingPreset) => void) | undefined
  readonly onAutomapRevealChange?: ((mode: AutomapRevealMode) => void) | undefined
  readonly onViewportChange?: ((profile: ViewportProfile) => void) | undefined
  readonly onHudLayoutModeChange?: ((mode: HudLayoutMode) => void) | undefined
  readonly onPluginsToggle?: (() => void) | undefined
  readonly onRefreshDisplay?: (() => void) | undefined
  readonly onClearCache?: (() => void | Promise<void>) | undefined
  /** Fullscreen enter/exit failed (default: `console.error`). */
  readonly onFullscreenError?: ((message: string) => void) | undefined
  /** Fired when a toolbar modal (`config` or `bug-report`) opens so other overlays can close. */
  readonly onModalOpen?: ((modal: 'config' | 'bug-report') => void) | undefined
  /** Optional runtime/session context attached to submitted bug reports. */
  readonly getBugReportContext?: (() => Record<string, unknown>) | undefined
  /** Fired after a bug report is successfully persisted to the server. */
  readonly onBugReportSubmitted?: ((
    res: BugReportSaveResponse,
    submission: BugReportSubmission,
  ) => void) | undefined
}

export interface ToolbarOptions {
  readonly store?: SettingsStore | undefined
  readonly container?: HTMLElement | null | undefined
  readonly pageProtocol?: string | undefined
  readonly allowedViewports?: readonly ViewportResolution[] | undefined
  readonly confirmReconnect?: ((message: string) => boolean) | undefined
  readonly submitBugReportFn?: ((
    submission: BugReportSubmission,
  ) => Promise<BugReportSaveResponse>) | undefined
  readonly callbacks?: ToolbarCallbacks | undefined
  /** Whether the runtime is a mobile/touch environment (defaults to `detectMobileTouchEnvironment()`). */
  readonly isMobile?: boolean | undefined
}

export interface ToolbarSnapshot {
  readonly connection: ToolbarConnectionState
  readonly settings: ClientSettings
  readonly viewportProfile: ViewportProfile
  readonly allowedViewports: readonly ViewportResolution[]
  readonly statusLabel: string
  readonly rttLabel: string
  readonly diagnosticBannerText: string | null
  readonly serverInputValue: string
  readonly serverInputValid: boolean
  readonly configModalOpen: boolean
  readonly bugModalOpen: boolean
}

export interface ContributionEntry {
  spec: ToolbarContributionSpec
  readonly el: HTMLElement | null
  readonly iconEl: HTMLElement | null
  readonly labelEl: HTMLElement | null
  readonly selectEl: HTMLSelectElement | null
}

export interface BugStatusState {
  readonly kind: 'none' | 'ok' | 'error'
  readonly message: string
}

export interface ToolbarContext {
  readonly store: SettingsStore
  readonly submitBugReportFn: (
    submission: BugReportSubmission,
  ) => Promise<BugReportSaveResponse>
  readonly callbacks: ToolbarCallbacks
  connection: ToolbarConnectionState
  allowedViewports: readonly ViewportResolution[]
  isMobileEnvironment: boolean
  serverInputValue: string
  serverInputValid: boolean
  cacheUsageBytes: number
  cacheClearedFlash: boolean
  pluginsReady: boolean
  pluginsHasWarning: boolean
  pluginsMenuOpen: boolean
  configModalOpen: boolean
  bugModalOpen: boolean
  bugSubmitting: boolean
  bugStatusState: BugStatusState
  readonly contributions: Map<string, ContributionEntry>

  rootEl: HTMLElement | null
  statusDotEl: HTMLElement | null
  statusTextEl: HTMLElement | null
  rttTextEl: HTMLElement | null
  refreshBtnEl: HTMLButtonElement | null
  refreshBtnIconEl: HTMLElement | null
  langBtnEl: HTMLButtonElement | null
  langBtnIconEl: HTMLElement | null
  langBtnBadgeEl: HTMLElement | null
  configBtnEl: HTMLButtonElement | null
  configBtnIconEl: HTMLElement | null
  bugBtnEl: HTMLButtonElement | null
  bugBtnIconEl: HTMLElement | null

  configOverlayEl: HTMLElement | null
  configBodyEl: HTMLElement | null
  configTitleEl: HTMLElement | null
  configSubtitleEl: HTMLElement | null
  configCloseBtnEl: HTMLButtonElement | null
  displayModeLabelEl: HTMLElement | null
  viewportLabelEl: HTMLElement | null
  viewportSelectEl: HTMLSelectElement | null
  fpsLabelEl: HTMLElement | null
  worldFpsSelectEl: HTMLSelectElement | null
  graphicsLabelEl: HTMLElement | null
  graphicsSelectEl: HTMLSelectElement | null
  hudLayoutRowEl: HTMLElement | null
  hudLayoutLabelEl: HTMLElement | null
  hudLayoutSelectEl: HTMLSelectElement | null
  joystickModeRowEl: HTMLElement | null
  joystickModeLabelEl: HTMLElement | null
  joystickModeSelectEl: HTMLSelectElement | null
  volumeLabelEl: HTMLElement | null
  muteBtnEl: HTMLButtonElement | null
  muteBtnIconEl: HTMLElement | null
  muteBtnLabelEl: HTMLElement | null
  volumeSliderEl: HTMLInputElement | null
  volumeValueEl: HTMLElement | null
  cacheRowLabelEl: HTMLElement | null
  fullscreenBtnEl: HTMLButtonElement | null
  fullscreenBtnIconEl: HTMLElement | null
  fullscreenBtnLabelEl: HTMLElement | null
  fullscreen: FullscreenController | null
  cacheClearBtnEl: HTMLButtonElement | null
  cacheClearBtnIconEl: HTMLElement | null
  cacheClearBtnLabelEl: HTMLElement | null
  serverRowEl: HTMLElement | null
  serverLabelEl: HTMLElement | null
  serverInputEl: HTMLInputElement | null
  serverApplyBtnEl: HTMLButtonElement | null
  serverStatusEl: HTMLElement | null
  multiboxSlotEl: HTMLElement | null
  multiboxRowLabelEl: HTMLElement | null
  multiboxToggleBtnEl: HTMLButtonElement | null
  multiboxAlertBtnEl: HTMLButtonElement | null

  bugOverlayEl: HTMLElement | null
  bugTitleEl: HTMLElement | null
  bugSubtitleEl: HTMLElement | null
  bugCloseBtnEl: HTMLButtonElement | null
  bugTitleLabelEl: HTMLElement | null
  bugTitleInputEl: HTMLInputElement | null
  bugCategoryLabelEl: HTMLElement | null
  bugCategorySelectEl: HTMLSelectElement | null
  bugDescLabelEl: HTMLElement | null
  bugDescInputEl: HTMLTextAreaElement | null
  bugStatusMsgEl: HTMLElement | null
  bugCancelBtnEl: HTMLButtonElement | null
  bugSubmitBtnEl: HTMLButtonElement | null

  qqBtnEl: HTMLButtonElement | null
  qqBtnIconEl: HTMLElement | null
  qqBtnLabelEl: HTMLElement | null
  qqCopiedTimeoutId: ReturnType<typeof setTimeout> | null

  pluginsBtnEl: HTMLButtonElement | null
  pluginsBtnLabelEl: HTMLElement | null
  pluginSlotEl: HTMLElement | null
  diagBannerEl: HTMLElement | null

  getSnapshot(): ToolbarSnapshot
  syncDom(): void
  ensureStyles(doc: Document): void
  createFullscreenController(doc: Document): FullscreenController | null
  ensureCompareDocumentPositionShim(root: HTMLElement): void
  copyQqGroup(): Promise<boolean>
  triggerRefresh(): void
  toggleLanguage(): GameLang
  toggleConfigModal(): boolean
  toggleBugModal(): boolean
  closeConfigModal(): void
  closeBugModal(): void
  closeModals(): void
  submitServerHost(rawHost: string): ServerHostValidationResult & { readonly applied: boolean }
  submitBugReport(input?: BugReportInput): Promise<BugReportSaveResponse>
  setViewport(viewport: ViewportResolution): ViewportProfile
  setHudLayoutMode(mode: HudLayoutMode): HudLayoutMode
  setMobileJoystickMode(mode: MobileJoystickMode): MobileJoystickMode
  setMasterVolume(volume: number): number
  toggleAudioMuted(): boolean
  toggleMultiboxEnabled(): boolean
  toggleMultiboxAlertSoundEnabled(): boolean
  clearAssetCache(): Promise<number>
}
