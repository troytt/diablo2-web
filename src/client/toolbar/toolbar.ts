import {
  getGameLang,
  onLangChange,
  setLang,
  tToolbar,
  type GameLang,
} from '../i18n/lang.ts'
import {
  TOOLBAR_DROP_TRACKER_ICON_SVG,
  TOOLBAR_KILL_STATS_ICON_SVG,
  type ToolbarContributionHandle,
} from '../plugin-host/api.ts'
import type { ToolbarContributionSpec } from '../plugin-host/plugin-host-context.ts'
import {
  DEFAULT_HUD_LAYOUT_MODE,
  normalizeHudLayoutMode,
  normalizeMobileJoystickMode,
  VALID_VIEWPORT_RESOLUTIONS,
  validateServerHost,
  type AutomapRevealMode,
  type ClientLightingPreset,
  type ClientSettings,
  type HudLayoutMode,
  type MobileJoystickMode,
  type ServerHostValidationResult,
  type ViewportResolution,
} from '../settings/client-settings.ts'
import { getGlobalSettingsStore, type SettingsStore } from '../settings/settings-store.ts'
import { FullscreenController, type FullscreenDocLike } from './fullscreen-controller.ts'
import toolbarStyles from './toolbar.css?inline'
import { clearClientAssetCache } from '../sw/register.ts'
import { closeModalDomOverlay } from '../ui/dom-overlay.ts'
import { detectMobileTouchEnvironment } from '../ui/touch-controls.ts'
import {
  DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS,
  getViewportProfile,
  pickFallbackViewport,
  type ViewportProfile,
} from '../view/viewport-profile.ts'
import {
  BUG_REPORT_CATEGORIES,
  TOOLBAR_BUG_ICON_SVG,
  TOOLBAR_CACHE_CLEAR_ICON_SVG,
  TOOLBAR_CONFIG_ICON_SVG,
  TOOLBAR_FULLSCREEN_ENTER_ICON_SVG,
  TOOLBAR_FULLSCREEN_EXIT_ICON_SVG,
  TOOLBAR_LANG_ICON_SVG,
  TOOLBAR_PLUGINS_ICON_SVG,
  TOOLBAR_QQ_GROUP,
  TOOLBAR_QQ_ICON_SVG,
  TOOLBAR_REFRESH_ICON_SVG,
  TOOLBAR_VOLUME_MUTE_ICON_SVG,
  TOOLBAR_VOLUME_ON_ICON_SVG,
} from './toolbar-constants.ts'
import type {
  BugReportCategory,
  BugReportInput,
  BugReportSaveResponse,
  BugReportSubmission,
  ContributionEntry,
  ToolbarCallbacks,
  ToolbarConnectionPhase,
  ToolbarConnectionState,
  ToolbarContext,
  ToolbarDiagnosticKind,
  ToolbarOptions,
  ToolbarSnapshot,
} from './toolbar-context.ts'
import { addToolbarContribution, mountToolbarDom } from './toolbar-dom.ts'
import {
  closeToolbarBugModal,
  closeToolbarConfigModal,
  defaultSubmitBugReport,
  mountMobileConfigRows,
  openToolbarBugModal,
  openToolbarConfigModal,
  submitToolbarBugReport,
  unmountMobileConfigRows,
} from './toolbar-modals.ts'
import { syncToolbarDom } from './toolbar-sync.ts'

export {
  BUG_REPORT_CATEGORIES,
  TOOLBAR_BUG_ICON_SVG,
  TOOLBAR_CACHE_CLEAR_ICON_SVG,
  TOOLBAR_CONFIG_ICON_SVG,
  TOOLBAR_DROP_TRACKER_ICON_SVG,
  TOOLBAR_FULLSCREEN_ENTER_ICON_SVG,
  TOOLBAR_FULLSCREEN_EXIT_ICON_SVG,
  TOOLBAR_KILL_STATS_ICON_SVG,
  TOOLBAR_LANG_ICON_SVG,
  TOOLBAR_PLUGINS_ICON_SVG,
  TOOLBAR_QQ_GROUP,
  TOOLBAR_QQ_ICON_SVG,
  TOOLBAR_REFRESH_ICON_SVG,
  TOOLBAR_VOLUME_MUTE_ICON_SVG,
  TOOLBAR_VOLUME_ON_ICON_SVG,
}
export type {
  BugReportCategory,
  BugReportSaveResponse,
  BugReportSubmission,
  ToolbarCallbacks,
  ToolbarConnectionPhase,
  ToolbarConnectionState,
  ToolbarDiagnosticKind,
  ToolbarOptions,
  ToolbarSnapshot,
}

export class Toolbar implements ToolbarContext {
  /** @internal */ readonly store: SettingsStore
  private readonly pageProtocol: string
  private readonly confirmReconnectFn: (message: string) => boolean
  /** @internal */ readonly submitBugReportFn: (
    submission: BugReportSubmission,
  ) => Promise<BugReportSaveResponse>
  /** @internal */ readonly callbacks: ToolbarCallbacks
  /** @internal */ connection: ToolbarConnectionState = {
    phase: 'disconnected',
    rttMs: null,
    diagnosticKind: 'none',
  }
  /** @internal */ allowedViewports: readonly ViewportResolution[]
  /** @internal */ isMobileEnvironment: boolean
  /** @internal */ serverInputValue: string
  /** @internal */ serverInputValid = true
  /** @internal */ cacheUsageBytes = 0
  /** @internal */ cacheClearedFlash = false
  /** @internal */ pluginsReady = false
  /** @internal */ pluginsHasWarning = false
  /** @internal */ pluginsMenuOpen = false
  /** @internal */ configModalOpen = false
  /** @internal */ bugModalOpen = false
  /** @internal */ bugSubmitting = false
  /** @internal */ bugStatusState: {
    readonly kind: 'none' | 'ok' | 'error'
    readonly message: string
  } = { kind: 'none', message: '' }
  /** @internal */ readonly contributions = new Map<string, ContributionEntry>()
  private unsubscribeStore: (() => void) | null = null
  private unsubscribeLang: (() => void) | null = null

  // Optional real DOM elements when mounted in browser
  /** @internal */ rootEl: HTMLElement | null = null
  /** @internal */ statusDotEl: HTMLElement | null = null
  /** @internal */ statusTextEl: HTMLElement | null = null
  /** @internal */ rttTextEl: HTMLElement | null = null
  /** @internal */ refreshBtnEl: HTMLButtonElement | null = null
  /** @internal */ refreshBtnIconEl: HTMLElement | null = null
  private refreshSpinTimer: ReturnType<typeof setTimeout> | null = null
  /** @internal */ langBtnEl: HTMLButtonElement | null = null
  /** @internal */ langBtnIconEl: HTMLElement | null = null
  /** @internal */ langBtnBadgeEl: HTMLElement | null = null
  /** @internal */ configBtnEl: HTMLButtonElement | null = null
  /** @internal */ configBtnIconEl: HTMLElement | null = null
  /** @internal */ bugBtnEl: HTMLButtonElement | null = null
  /** @internal */ bugBtnIconEl: HTMLElement | null = null

  // Config modal DOM elements
  /** @internal */ configOverlayEl: HTMLElement | null = null
  /** @internal */ configBodyEl: HTMLElement | null = null
  /** @internal */ configTitleEl: HTMLElement | null = null
  /** @internal */ configSubtitleEl: HTMLElement | null = null
  /** @internal */ configCloseBtnEl: HTMLButtonElement | null = null
  /** @internal */ displayModeLabelEl: HTMLElement | null = null
  /** @internal */ viewportLabelEl: HTMLElement | null = null
  /** @internal */ viewportSelectEl: HTMLSelectElement | null = null
  /** @internal */ fpsLabelEl: HTMLElement | null = null
  /** @internal */ worldFpsSelectEl: HTMLSelectElement | null = null
  /** @internal */ graphicsLabelEl: HTMLElement | null = null
  /** @internal */ graphicsSelectEl: HTMLSelectElement | null = null
  /** @internal */ hudLayoutRowEl: HTMLElement | null = null
  /** @internal */ hudLayoutLabelEl: HTMLElement | null = null
  /** @internal */ hudLayoutSelectEl: HTMLSelectElement | null = null
  /** @internal */ joystickModeRowEl: HTMLElement | null = null
  /** @internal */ joystickModeLabelEl: HTMLElement | null = null
  /** @internal */ joystickModeSelectEl: HTMLSelectElement | null = null
  /** @internal */ volumeLabelEl: HTMLElement | null = null
  /** @internal */ muteBtnEl: HTMLButtonElement | null = null
  /** @internal */ muteBtnIconEl: HTMLElement | null = null
  /** @internal */ muteBtnLabelEl: HTMLElement | null = null
  /** @internal */ volumeSliderEl: HTMLInputElement | null = null
  /** @internal */ volumeValueEl: HTMLElement | null = null
  /** @internal */ cacheRowLabelEl: HTMLElement | null = null
  /** @internal */ fullscreenBtnEl: HTMLButtonElement | null = null
  /** @internal */ fullscreenBtnIconEl: HTMLElement | null = null
  /** @internal */ fullscreenBtnLabelEl: HTMLElement | null = null
  /** @internal */ fullscreen: FullscreenController | null = null
  /** @internal */ cacheClearBtnEl: HTMLButtonElement | null = null
  /** @internal */ cacheClearBtnIconEl: HTMLElement | null = null
  /** @internal */ cacheClearBtnLabelEl: HTMLElement | null = null
  /** @internal */ serverRowEl: HTMLElement | null = null
  /** @internal */ serverLabelEl: HTMLElement | null = null
  /** @internal */ serverInputEl: HTMLInputElement | null = null
  /** @internal */ serverApplyBtnEl: HTMLButtonElement | null = null
  /** @internal */ serverStatusEl: HTMLElement | null = null
  /** @internal */ multiboxSlotEl: HTMLElement | null = null
  /** @internal */ multiboxRowLabelEl: HTMLElement | null = null
  /** @internal */ multiboxToggleBtnEl: HTMLButtonElement | null = null
  /** @internal */ multiboxAlertBtnEl: HTMLButtonElement | null = null

  // Bug report modal DOM elements
  /** @internal */ bugOverlayEl: HTMLElement | null = null
  /** @internal */ bugTitleEl: HTMLElement | null = null
  /** @internal */ bugSubtitleEl: HTMLElement | null = null
  /** @internal */ bugCloseBtnEl: HTMLButtonElement | null = null
  /** @internal */ bugTitleLabelEl: HTMLElement | null = null
  /** @internal */ bugTitleInputEl: HTMLInputElement | null = null
  /** @internal */ bugCategoryLabelEl: HTMLElement | null = null
  /** @internal */ bugCategorySelectEl: HTMLSelectElement | null = null
  /** @internal */ bugDescLabelEl: HTMLElement | null = null
  /** @internal */ bugDescInputEl: HTMLTextAreaElement | null = null
  /** @internal */ bugStatusMsgEl: HTMLElement | null = null
  /** @internal */ bugCancelBtnEl: HTMLButtonElement | null = null
  /** @internal */ bugSubmitBtnEl: HTMLButtonElement | null = null

  /** @internal */ qqBtnEl: HTMLButtonElement | null = null
  /** @internal */ qqBtnIconEl: HTMLElement | null = null
  /** @internal */ qqBtnLabelEl: HTMLElement | null = null
  /** @internal */ qqCopiedTimeoutId: ReturnType<typeof setTimeout> | null = null

  /** @internal */ pluginsBtnEl: HTMLButtonElement | null = null
  /** @internal */ pluginsBtnLabelEl: HTMLElement | null = null
  /** @internal */ pluginSlotEl: HTMLElement | null = null
  /** @internal */ diagBannerEl: HTMLElement | null = null

  private readonly handleWindowKeyDownCapture = (e: KeyboardEvent): void => {
    if (!this.configModalOpen && !this.bugModalOpen) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopImmediatePropagation()
      this.closeModals()
    }
  }

  private readonly handleWindowKeyBubble = (e: KeyboardEvent): void => {
    if (!this.configModalOpen && !this.bugModalOpen) return
    e.stopImmediatePropagation()
  }

  constructor(options?: ToolbarOptions) {
    this.store = options?.store ?? getGlobalSettingsStore()
    this.pageProtocol =
      options?.pageProtocol ??
      (typeof window !== 'undefined' && window.location ? window.location.protocol : 'https:')
    this.allowedViewports =
      options?.allowedViewports && options.allowedViewports.length > 0
        ? [...options.allowedViewports]
        : [...DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS]
    this.confirmReconnectFn =
      options?.confirmReconnect ??
      ((msg: string) =>
        typeof window !== 'undefined' && typeof window.confirm === 'function'
          ? window.confirm(msg)
          : true)
    this.submitBugReportFn = options?.submitBugReportFn ?? defaultSubmitBugReport
    this.callbacks = options?.callbacks ?? {}
    this.isMobileEnvironment = options?.isMobile ?? detectMobileTouchEnvironment()
    this.serverInputValue = this.store.get().serverHost

    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      this.mountDom(options?.container ?? null)
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', this.handleWindowKeyDownCapture, true)
      window.addEventListener('keydown', this.handleWindowKeyBubble, false)
      window.addEventListener('keyup', this.handleWindowKeyBubble, false)
    }

    this.unsubscribeStore = this.store.subscribe((next, prev, changedKeys) => {
      if (changedKeys.includes('serverHost')) {
        this.serverInputValue = next.serverHost
        this.serverInputValid = true
      }
      if (changedKeys.includes('lang') && next.lang !== prev.lang) {
        this.callbacks.onLangChange?.(next.lang)
      }
      if (changedKeys.includes('lightingPreset') && next.lightingPreset !== prev.lightingPreset) {
        this.callbacks.onLightingChange?.(next.lightingPreset)
      }
      if (changedKeys.includes('automapReveal') && next.automapReveal !== prev.automapReveal) {
        this.callbacks.onAutomapRevealChange?.(next.automapReveal)
      }
      if (changedKeys.includes('viewport') && next.viewport !== prev.viewport) {
        this.callbacks.onViewportChange?.(getViewportProfile(next.viewport))
      }
      if (changedKeys.includes('hudLayoutMode') && next.hudLayoutMode !== prev.hudLayoutMode) {
        this.callbacks.onHudLayoutModeChange?.(next.hudLayoutMode ?? DEFAULT_HUD_LAYOUT_MODE)
      }
      this.syncDom()
    })

    this.unsubscribeLang = onLangChange(() => {
      this.syncDom()
    })
  }

  getElement(): HTMLElement | null {
    return this.rootEl
  }

  getSettings(): ClientSettings {
    return this.store.get()
  }

  getConnectionState(): ToolbarConnectionState {
    return this.connection
  }

  isActiveSession(): boolean {
    const p = this.connection.phase
    return p === 'connecting' || p === 'bncs' || p === 'mcp' || p === 'd2gs'
  }

  setConnectionState(
    next: Partial<ToolbarConnectionState> & { readonly phase: ToolbarConnectionPhase },
  ): void {
    this.connection = {
      phase: next.phase,
      rttMs: next.rttMs !== undefined ? next.rttMs : this.connection.rttMs,
      diagnosticKind:
        next.diagnosticKind ??
        (next.phase === 'error' ? this.connection.diagnosticKind ?? 'custom' : 'none'),
      diagnosticMessage: next.diagnosticMessage,
    }
    this.syncDom()
  }

  setRttMs(rttMs: number | null): void {
    this.connection = {
      ...this.connection,
      rttMs: rttMs !== null && Number.isFinite(rttMs) ? Math.max(0, Math.round(rttMs)) : null,
    }
    this.syncDom()
  }

  reportDiagnostic(kind: ToolbarDiagnosticKind, customMessage?: string): void {
    this.connection = {
      ...this.connection,
      phase: kind === 'none' ? this.connection.phase : 'error',
      diagnosticKind: kind,
      diagnosticMessage: customMessage,
    }
    this.syncDom()
  }

  clearDiagnostic(): void {
    this.connection = {
      ...this.connection,
      diagnosticKind: 'none',
      diagnosticMessage: undefined,
    }
    this.syncDom()
  }

  setDiagBanner(text: string | null): void {
    if (text && text.trim().length > 0) {
      this.reportDiagnostic('custom', text)
    } else {
      this.clearDiagnostic()
    }
  }

  /**
   * Attempt to apply a new `serverHost`.
   * - Validates against `validateServerHost` (rejects bare IP on `https:`).
   * - If currently in an active session (`connecting | bncs | mcp | d2gs`), asks for confirmation before disconnecting & reconnecting.
   */
  submitServerHost(rawHost: string): ServerHostValidationResult & { readonly applied: boolean } {
    this.serverInputValue = rawHost
    const check = validateServerHost(rawHost, this.pageProtocol)
    if (!check.valid) {
      this.serverInputValid = false
      const lang = this.store.get().lang
      const msg = lang === 'en' ? check.errorMessage : (check.errorMessageZh ?? check.errorMessage)
      this.connection = {
        ...this.connection,
        diagnosticKind: check.reason === 'bare_ip_on_https' ? 'bare_ip_on_https' : 'invalid_host',
        diagnosticMessage: msg,
      }
      this.syncDom()
      return { ...check, applied: false }
    }

    const prevHost = this.store.get().serverHost
    if (check.normalizedHost === prevHost) {
      this.serverInputValue = check.normalizedHost
      this.serverInputValid = true
      if (
        this.connection.diagnosticKind === 'bare_ip_on_https' ||
        this.connection.diagnosticKind === 'invalid_host'
      ) {
        this.clearDiagnostic()
      } else {
        this.syncDom()
      }
      return { ...check, applied: true }
    }

    if (this.isActiveSession()) {
      const confirmMsg = tToolbar('toolbar.server.confirmReconnect', this.store.get().lang)
      if (!this.confirmReconnectFn(confirmMsg)) {
        this.serverInputValue = prevHost
        this.serverInputValid = true
        this.syncDom()
        return { ...check, applied: false }
      }
    }

    this.serverInputValid = true
    this.serverInputValue = check.normalizedHost
    if (
      this.connection.diagnosticKind === 'bare_ip_on_https' ||
      this.connection.diagnosticKind === 'invalid_host'
    ) {
      this.connection = {
        ...this.connection,
        diagnosticKind: 'none',
        diagnosticMessage: undefined,
      }
    }
    this.store.setServerHost(check.normalizedHost, this.pageProtocol)
    this.callbacks.onServerHostReconnect?.(check.normalizedHost, prevHost)
    this.syncDom()
    return { ...check, applied: true }
  }

  setLanguage(lang: GameLang): void {
    this.store.set({ lang })
    setLang(lang)
    this.syncDom()
  }

  setLang(lang: GameLang): void {
    this.setLanguage(lang)
  }

  toggleLanguage(): GameLang {
    const next: GameLang = this.store.get().lang === 'en' ? 'zh' : 'en'
    this.setLanguage(next)
    return next
  }

  setMasterVolume(volume: number): number {
    const clamped = Number.isFinite(volume)
      ? Math.min(1, Math.max(0, Math.round(volume * 100) / 100))
      : this.store.get().masterVolume
    this.store.set({ masterVolume: clamped })
    if (clamped > 0 && this.store.get().audioMuted) {
      this.store.set({ audioMuted: false })
    }
    this.syncDom()
    return clamped
  }

  setAudioMuted(muted: boolean): void {
    this.store.set({ audioMuted: Boolean(muted) })
    this.syncDom()
  }

  toggleAudioMuted(): boolean {
    const next = !this.store.get().audioMuted
    this.setAudioMuted(next)
    return next
  }

  setMultiboxEnabled(enabled: boolean): void {
    this.store.set({ multiboxEnabled: Boolean(enabled) })
    this.syncDom()
  }

  toggleMultiboxEnabled(): boolean {
    const next = !(this.store.get().multiboxEnabled ?? false)
    this.setMultiboxEnabled(next)
    return next
  }

  setMultiboxAlertSoundEnabled(enabled: boolean): void {
    this.store.set({ multiboxAlertSoundEnabled: Boolean(enabled) })
    this.syncDom()
  }

  toggleMultiboxAlertSoundEnabled(): boolean {
    const next = !(this.store.get().multiboxAlertSoundEnabled ?? true)
    this.setMultiboxAlertSoundEnabled(next)
    return next
  }

  setHudLayoutMode(mode: HudLayoutMode): HudLayoutMode {
    const normalized = normalizeHudLayoutMode(mode)
    this.store.set({ hudLayoutMode: normalized })
    this.syncDom()
    return normalized
  }

  setMobileJoystickMode(mode: MobileJoystickMode): MobileJoystickMode {
    const normalized = normalizeMobileJoystickMode(mode)
    this.store.set({ mobileJoystickMode: normalized })
    this.syncDom()
    return normalized
  }

  isMobile(): boolean {
    return this.isMobileEnvironment
  }

  setMobileEnvironment(isMobile: boolean): void {
    const next = Boolean(isMobile)
    if (next === this.isMobileEnvironment) return
    this.isMobileEnvironment = next
    if (typeof document !== 'undefined' && this.configBodyEl) {
      if (next) {
        this.mountMobileConfigRows(document)
      } else {
        this.unmountMobileConfigRows()
      }
    }
    this.syncDom()
  }

  getMultiboxSlotElement(): HTMLElement | null {
    return this.multiboxSlotEl
  }

  getConfigModalOverlayElement(): HTMLElement | null {
    return this.configOverlayEl
  }

  getBugModalOverlayElement(): HTMLElement | null {
    return this.bugOverlayEl
  }

  isConfigModalOpen(): boolean {
    return this.configModalOpen
  }

  openConfigModal(): void {
    openToolbarConfigModal(this)
  }

  closeConfigModal(): void {
    closeToolbarConfigModal(this)
  }

  toggleConfigModal(): boolean {
    if (this.configModalOpen) {
      this.closeConfigModal()
    } else {
      this.openConfigModal()
    }
    return this.configModalOpen
  }

  isBugModalOpen(): boolean {
    return this.bugModalOpen
  }

  openBugModal(): void {
    openToolbarBugModal(this)
  }

  closeBugModal(): void {
    closeToolbarBugModal(this)
  }

  toggleBugModal(): boolean {
    if (this.bugModalOpen) {
      this.closeBugModal()
    } else {
      this.openBugModal()
    }
    return this.bugModalOpen
  }

  closeModals(): void {
    this.closeConfigModal()
    this.closeBugModal()
  }

  triggerRefresh(): void {
    this.closeModals()
    if (this.refreshBtnEl) {
      this.refreshBtnEl.className = 'd2-toolbar__btn d2-toolbar__btn--icon is-refreshing'
      if (this.refreshSpinTimer !== null) {
        clearTimeout(this.refreshSpinTimer)
      }
      this.refreshSpinTimer = setTimeout(() => {
        this.refreshSpinTimer = null
        if (this.refreshBtnEl) {
          this.refreshBtnEl.className = 'd2-toolbar__btn d2-toolbar__btn--icon'
        }
      }, 450)
    }
    this.callbacks.onRefreshDisplay?.()
  }

  async copyQqGroup(): Promise<boolean> {
    const text = TOOLBAR_QQ_GROUP
    let copied = false
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(text)
        copied = true
      }
    } catch {
      copied = false
    }
    if (!copied) {
      copied = this.fallbackCopyText(text)
    }
    if (copied) {
      this.showQqCopiedFeedback()
    }
    return copied
  }

  private fallbackCopyText(text: string): boolean {
    if (typeof document === 'undefined') return false
    try {
      const textarea = document.createElement('textarea')
      textarea.value = text
      textarea.setAttribute('readonly', '')
      textarea.style.position = 'fixed'
      textarea.style.left = '-9999px'
      textarea.style.top = '0'
      textarea.style.opacity = '0'
      document.body?.appendChild(textarea)
      if (typeof textarea.select === 'function') {
        textarea.select()
      }
      if (typeof textarea.setSelectionRange === 'function') {
        textarea.setSelectionRange(0, text.length)
      }
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : true
      textarea.remove()
      return Boolean(ok)
    } catch {
      return false
    }
  }

  private showQqCopiedFeedback(): void {
    if (this.qqCopiedTimeoutId !== null) {
      clearTimeout(this.qqCopiedTimeoutId)
      this.qqCopiedTimeoutId = null
    }
    const lang = this.store.get().lang || getGameLang()
    const copiedText = tToolbar('toolbar.qq.copied', lang)
    if (this.qqBtnLabelEl) {
      this.qqBtnLabelEl.textContent = copiedText
    }
    if (this.qqBtnEl) {
      this.qqBtnEl.className = 'd2-toolbar__btn d2-toolbar__qq-btn d2-toolbar__btn--active'
    }
    if (typeof setTimeout === 'function') {
      this.qqCopiedTimeoutId = setTimeout(() => {
        this.qqCopiedTimeoutId = null
        if (this.qqBtnEl) {
          this.qqBtnEl.className = 'd2-toolbar__btn d2-toolbar__qq-btn'
        }
        this.syncDom()
      }, 1500)
    }
  }

  async submitBugReport(input?: BugReportInput): Promise<BugReportSaveResponse> {
    return submitToolbarBugReport(this, input)
  }

  setLightingPreset(preset: ClientLightingPreset): void {
    this.store.set({ lightingPreset: preset })
    this.syncDom()
  }

  setAutomapReveal(mode: AutomapRevealMode): void {
    this.store.set({ automapReveal: mode })
    this.syncDom()
  }

  getAllowedViewports(): readonly ViewportResolution[] {
    return this.allowedViewports
  }

  setAllowedViewports(resolutions: readonly ViewportResolution[]): void {
    const valid = resolutions.filter((r): r is ViewportResolution =>
      (VALID_VIEWPORT_RESOLUTIONS as readonly string[]).includes(r),
    )
    this.allowedViewports =
      valid.length > 0 ? valid : [...DEFAULT_ALLOWED_VIEWPORT_RESOLUTIONS]
    const current = this.store.get().viewport
    if (!this.allowedViewports.includes(current)) {
      this.store.set({ viewport: pickFallbackViewport(this.allowedViewports) })
    }
    this.syncDom()
  }

  setViewport(viewport: ViewportResolution): ViewportProfile {
    const target: ViewportResolution = this.allowedViewports.includes(viewport)
      ? viewport
      : pickFallbackViewport(this.allowedViewports)
    this.store.set({ viewport: target })
    this.syncDom()
    return getViewportProfile(target)
  }

  /** Advance to the next resolution in `allowedViewports` order, wrapping back to the first. */
  toggleViewport(): ViewportProfile {
    const order = this.allowedViewports
    const currentIdx = order.indexOf(this.store.get().viewport)
    const next = order[(currentIdx + 1) % order.length]!
    return this.setViewport(next)
  }

  setWorldRenderFps(fps: 0 | 30 | 60): 0 | 30 | 60 {
    const normalized: 0 | 30 | 60 = fps === 0 ? 0 : fps === 30 ? 30 : 60
    this.store.set({ worldRenderFps: normalized })
    this.syncDom()
    return normalized
  }

  isFullscreenActive(): boolean {
    return this.fullscreen ? this.fullscreen.isActive() : false
  }

  isFullscreenSupported(): boolean {
    return this.fullscreen ? this.fullscreen.isSupported() : false
  }

  toggleFullscreen(): void {
    if (this.fullscreen) {
      void this.fullscreen.toggle()
    }
  }

  setPluginsButtonState(state: {
    readonly ready: boolean
    readonly hasWarning: boolean
    readonly open?: boolean | undefined
  }): void {
    this.pluginsReady = state.ready
    this.pluginsHasWarning = state.hasWarning
    if (state.open !== undefined) {
      this.pluginsMenuOpen = state.open
      if (state.open) {
        this.configModalOpen = false
        this.bugModalOpen = false
      }
    }
    this.syncDom()
  }

  registerContribution(spec: ToolbarContributionSpec): ToolbarContributionHandle {
    return this.addContribution(spec)
  }

  addContribution(spec: ToolbarContributionSpec): ToolbarContributionHandle {
    return addToolbarContribution(this, spec)
  }

  setAssetCacheUsageBytes(bytes: number): void {
    this.cacheUsageBytes = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
    this.syncDom()
  }

  async clearAssetCache(): Promise<number> {
    const res = await clearClientAssetCache()
    this.cacheUsageBytes = 0
    this.cacheClearedFlash = true
    this.syncDom()
    await this.callbacks.onClearCache?.()
    setTimeout(() => {
      this.cacheClearedFlash = false
      this.syncDom()
    }, 1500)
    return res.deletedEntries
  }

  getSnapshot(): ToolbarSnapshot {
    const settings = this.store.get()
    const lang = settings.lang || getGameLang()
    const statusKey = `toolbar.status.${this.connection.phase}` as const
    const statusLabel = tToolbar(statusKey, lang)
    const rttLabel =
      this.connection.phase === 'local' ? '' : this.connection.rttMs !== null ? `${this.connection.rttMs} ms` : '-- ms'

    let diagnosticBannerText: string | null = null
    const kind = this.connection.diagnosticKind ?? 'none'
    if (kind === 'quota_exceeded') {
      diagnosticBannerText = tToolbar('toolbar.diag.quotaExceeded', lang)
    } else if (kind === 'tls_error') {
      diagnosticBannerText = tToolbar('toolbar.diag.tlsError', lang)
    } else if (kind === 'bare_ip_on_https') {
      diagnosticBannerText =
        this.connection.diagnosticMessage ?? tToolbar('toolbar.diag.bareIpHttps', lang)
    } else if (kind === 'invalid_host' || kind === 'custom') {
      diagnosticBannerText = this.connection.diagnosticMessage ?? null
    }

    return {
      connection: this.connection,
      settings,
      viewportProfile: getViewportProfile(settings.viewport),
      allowedViewports: this.allowedViewports,
      statusLabel,
      rttLabel,
      diagnosticBannerText,
      serverInputValue: this.serverInputValue,
      serverInputValid: this.serverInputValid,
      configModalOpen: this.configModalOpen,
      bugModalOpen: this.bugModalOpen,
    }
  }

  destroy(): void {
    this.configModalOpen = false
    this.bugModalOpen = false
    closeModalDomOverlay(this.configOverlayEl)
    closeModalDomOverlay(this.bugOverlayEl)
    if (this.refreshSpinTimer !== null) {
      clearTimeout(this.refreshSpinTimer)
      this.refreshSpinTimer = null
    }
    if (this.qqCopiedTimeoutId !== null) {
      clearTimeout(this.qqCopiedTimeoutId)
      this.qqCopiedTimeoutId = null
    }
    this.unsubscribeStore?.()
    this.unsubscribeStore = null
    this.unsubscribeLang?.()
    this.unsubscribeLang = null
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', this.handleWindowKeyDownCapture, true)
      window.removeEventListener('keydown', this.handleWindowKeyBubble, false)
      window.removeEventListener('keyup', this.handleWindowKeyBubble, false)
    }
    this.contributions.clear()
    this.fullscreen?.dispose()
    this.fullscreen = null
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl)
    }
    this.rootEl = null
    this.configBodyEl = null
    this.hudLayoutRowEl = null
    this.hudLayoutLabelEl = null
    this.hudLayoutSelectEl = null
    this.joystickModeRowEl = null
    this.joystickModeLabelEl = null
    this.joystickModeSelectEl = null
  }

  /** @internal */ ensureStyles(doc: Document): void {
    if (!doc.head || doc.getElementById('d2-toolbar-styles')) return
    const styleEl = doc.createElement('style')
    styleEl.id = 'd2-toolbar-styles'
    styleEl.textContent = toolbarStyles
    doc.head.appendChild(styleEl)
  }

  /** @internal */ createFullscreenController(doc: Document): FullscreenController | null {
    const fsDoc = doc as Partial<FullscreenDocLike> & { documentElement?: HTMLElement | null }
    if (
      !fsDoc.documentElement ||
      typeof fsDoc.addEventListener !== 'function' ||
      typeof fsDoc.removeEventListener !== 'function' ||
      typeof fsDoc.exitFullscreen !== 'function'
    ) {
      return null
    }
    return new FullscreenController({
      doc: doc as unknown as FullscreenDocLike,
      target: fsDoc.documentElement,
      onChange: () => {
        this.syncDom()
      },
      onError: (kind, detail) => {
        const message = `${tToolbar('toolbar.fullscreen.failed', this.store.get().lang)} (${kind}): ${detail}`
        if (this.callbacks.onFullscreenError) {
          this.callbacks.onFullscreenError(message)
        } else {
          console.error('[toolbar]', message)
        }
        this.syncDom()
      },
    })
  }

  private mountDom(container: HTMLElement | null): void {
    mountToolbarDom(this, container)
  }

  private mountMobileConfigRows(doc: Document): void {
    mountMobileConfigRows(this, doc)
  }

  private unmountMobileConfigRows(): void {
    unmountMobileConfigRows(this)
  }

  /** @internal */
  ensureCompareDocumentPositionShim(root: HTMLElement): void {
    const g = globalThis as Record<string, unknown>
    if (typeof g.Node === 'undefined') {
      class NodeShim {
        static readonly DOCUMENT_POSITION_DISCONNECTED = 1
        static readonly DOCUMENT_POSITION_PRECEDING = 2
        static readonly DOCUMENT_POSITION_FOLLOWING = 4
        static readonly DOCUMENT_POSITION_CONTAINS = 8
        static readonly DOCUMENT_POSITION_CONTAINED_BY = 16
        static readonly DOCUMENT_POSITION_IMPLEMENTATION_SPECIFIC = 32
      }
      g.Node = NodeShim
    }
    if (
      typeof (root as { compareDocumentPosition?: unknown }).compareDocumentPosition !==
      'function'
    ) {
      type TreeNode = {
        parentNode?: TreeNode | null
        childNodes?: TreeNode[]
        children?: TreeNode[]
      }
      const compareDocPos = function (this: TreeNode, other: unknown): number {
        if (!other || this === other) return 0
        let top: TreeNode = this
        while (top.parentNode) {
          top = top.parentNode
        }
        const order: TreeNode[] = []
        const walk = (n: TreeNode): void => {
          order.push(n)
          const kids = n.childNodes ?? n.children ?? []
          if (Array.isArray(kids)) {
            for (const c of kids) {
              walk(c)
            }
          }
        }
        walk(top)
        const selfIdx = order.indexOf(this)
        const otherIdx = order.indexOf(other as TreeNode)
        if (selfIdx < 0 || otherIdx < 0) return 1
        return otherIdx > selfIdx ? 4 : 2
      }
      const proto = Object.getPrototypeOf(root) as Record<string, unknown> | null
      if (proto && proto !== Object.prototype) {
        proto.compareDocumentPosition = compareDocPos
      }
      const attachCompare = (node: unknown): void => {
        if (!node || typeof node !== 'object') return
        const rec = node as Record<string, unknown>
        if (typeof rec.compareDocumentPosition !== 'function') {
          rec.compareDocumentPosition = compareDocPos
        }
        const kids = (rec.childNodes ?? rec.children) as unknown[] | undefined
        if (Array.isArray(kids)) {
          for (const k of kids) attachCompare(k)
        }
      }
      attachCompare(root)
    }
  }

  /** @internal */
  syncDom(): void {
    syncToolbarDom(this)
  }
}
