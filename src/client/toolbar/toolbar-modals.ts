/**
 * Toolbar configuration modal, mobile config rows, and bug-report modal helpers.
 */

import { getGameLang, tToolbar } from '../i18n/lang.ts'
import {
  DEFAULT_HUD_LAYOUT_MODE,
  DEFAULT_MOBILE_JOYSTICK_MODE,
  VALID_HUD_LAYOUT_MODES,
  VALID_MOBILE_JOYSTICK_MODES,
  type HudLayoutMode,
  type MobileJoystickMode,
  type ViewportResolution,
} from '../settings/client-settings.ts'
import { normalizeGraphicsQuality, VALID_GRAPHICS_QUALITIES } from '../settings/graphics-quality.ts'
import { closeModalDomOverlay, openModalDomOverlay } from '../ui/dom-overlay.ts'
import { BUG_REPORT_CATEGORIES, TOOLBAR_CACHE_CLEAR_ICON_SVG } from './toolbar-constants.ts'
import type {
  BugReportCategory,
  BugReportInput,
  BugReportSaveResponse,
  BugReportSubmission,
  ToolbarContext,
} from './toolbar-context.ts'

function resolveBugApiEndpoint(): string {
  if (typeof window !== 'undefined' && window.location?.pathname) {
    if (window.location.pathname.startsWith('/diablo2/')) {
      return '/diablo2/api/bugs'
    }
  }
  return '/api/bugs'
}

export async function defaultSubmitBugReport(
  submission: BugReportSubmission,
): Promise<BugReportSaveResponse> {
  if (typeof fetch !== 'function') {
    throw new Error('fetch is not available in this environment')
  }
  const res = await fetch(resolveBugApiEndpoint(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(submission),
  })
  let payload: Partial<BugReportSaveResponse> | null = null
  try {
    payload = (await res.json()) as Partial<BugReportSaveResponse>
  } catch {
    payload = null
  }
  if (!res.ok || !payload?.ok || !payload.id) {
    throw new Error(payload?.error || `HTTP ${res.status}`)
  }
  return {
    ok: true,
    id: payload.id,
    savedAt: payload.savedAt,
    file: payload.file,
  }
}

export function openToolbarConfigModal(ctx: ToolbarContext): void {
  if (ctx.configModalOpen) {
    openModalDomOverlay(ctx.configOverlayEl)
    return
  }
  if (ctx.bugModalOpen) {
    ctx.bugModalOpen = false
    closeModalDomOverlay(ctx.bugOverlayEl)
  }
  ctx.configModalOpen = true
  ctx.serverInputValue = ctx.store.get().serverHost
  ctx.serverInputValid = true
  ctx.callbacks.onModalOpen?.('config')
  ctx.syncDom()
  if (ctx.configCloseBtnEl && typeof ctx.configCloseBtnEl.focus === 'function') {
    ctx.configCloseBtnEl.focus()
  }
}

export function closeToolbarConfigModal(ctx: ToolbarContext): void {
  const wasOpen = ctx.configModalOpen
  ctx.configModalOpen = false
  closeModalDomOverlay(ctx.configOverlayEl)
  if (!wasOpen) return
  ctx.serverInputValue = ctx.store.get().serverHost
  ctx.serverInputValid = true
  if (ctx.serverStatusEl) {
    ctx.serverStatusEl.hidden = true
  }
  if (ctx.serverInputEl) {
    ctx.serverInputEl.style.borderColor = ''
    ctx.serverInputEl.style.boxShadow = ''
  }
  ctx.syncDom()
  if (ctx.configBtnEl && typeof ctx.configBtnEl.focus === 'function') {
    ctx.configBtnEl.focus()
  }
}

export function openToolbarBugModal(ctx: ToolbarContext): void {
  if (ctx.bugModalOpen) {
    openModalDomOverlay(ctx.bugOverlayEl)
    return
  }
  if (ctx.configModalOpen) {
    ctx.configModalOpen = false
    closeModalDomOverlay(ctx.configOverlayEl)
  }
  ctx.bugModalOpen = true
  ctx.bugStatusState = { kind: 'none', message: '' }
  ctx.callbacks.onModalOpen?.('bug-report')
  ctx.syncDom()
  if (ctx.bugTitleInputEl && typeof ctx.bugTitleInputEl.focus === 'function') {
    ctx.bugTitleInputEl.focus()
  }
}

export function closeToolbarBugModal(ctx: ToolbarContext): void {
  const wasOpen = ctx.bugModalOpen
  ctx.bugModalOpen = false
  closeModalDomOverlay(ctx.bugOverlayEl)
  if (!wasOpen) return
  ctx.syncDom()
  if (ctx.bugBtnEl && typeof ctx.bugBtnEl.focus === 'function') {
    ctx.bugBtnEl.focus()
  }
}

export async function submitToolbarBugReport(
  ctx: ToolbarContext,
  input?: BugReportInput,
): Promise<BugReportSaveResponse> {
  const lang = ctx.store.get().lang || getGameLang()
  const rawTitle = input?.title ?? ctx.bugTitleInputEl?.value ?? ''
  const rawDesc = input?.description ?? ctx.bugDescInputEl?.value ?? ''
  const rawCat = (input?.category ??
    (ctx.bugCategorySelectEl?.value as BugReportCategory | undefined) ??
    'gameplay') as BugReportCategory
  const category: BugReportCategory = (
    BUG_REPORT_CATEGORIES as readonly string[]
  ).includes(rawCat)
    ? rawCat
    : 'gameplay'

  const title = rawTitle.trim()
  const description = rawDesc.trim()
  if (!title || !description) {
    const errMsg = tToolbar('toolbar.bug.errorEmpty', lang)
    ctx.bugStatusState = { kind: 'error', message: errMsg }
    ctx.syncDom()
    return { ok: false, id: '', error: errMsg }
  }

  const submission: BugReportSubmission = {
    title,
    category,
    description,
    clientTimestamp: new Date().toISOString(),
    connection: ctx.connection,
    settings: ctx.store.get(),
    pageUrl:
      typeof window !== 'undefined' && window.location ? window.location.href : undefined,
    userAgent:
      typeof navigator !== 'undefined' && navigator.userAgent
        ? navigator.userAgent
        : undefined,
    gameContext: ctx.callbacks.getBugReportContext?.(),
  }

  ctx.bugSubmitting = true
  ctx.bugStatusState = { kind: 'none', message: '' }
  ctx.syncDom()

  try {
    const res = await ctx.submitBugReportFn(submission)
    ctx.bugSubmitting = false
    if (!res.ok) {
      const msg = `${tToolbar('toolbar.bug.errorFailed', lang)}: ${res.error ?? 'Unknown'}`
      ctx.bugStatusState = { kind: 'error', message: msg }
      ctx.syncDom()
      return res
    }
    if (ctx.bugTitleInputEl) ctx.bugTitleInputEl.value = ''
    if (ctx.bugDescInputEl) ctx.bugDescInputEl.value = ''
    const savedText = `${tToolbar('toolbar.bug.saved', lang)} (#${res.id})`
    ctx.bugStatusState = { kind: 'ok', message: savedText }
    ctx.syncDom()
    ctx.callbacks.onBugReportSubmitted?.(res, submission)
    return res
  } catch (err) {
    ctx.bugSubmitting = false
    const detail = err instanceof Error ? err.message : String(err)
    const msg = `${tToolbar('toolbar.bug.errorFailed', lang)}: ${detail}`
    ctx.bugStatusState = { kind: 'error', message: msg }
    ctx.syncDom()
    return { ok: false, id: '', error: detail }
  }
}

export function mountConfigModal(ctx: ToolbarContext, doc: Document): HTMLElement {
  // Modal 1: Configuration Modal (#d2-config-modal-overlay)
  const configOverlay = doc.createElement('div')
  configOverlay.id = 'd2-config-modal-overlay'
  configOverlay.className = 'd2-toolbar-modal-overlay'
  configOverlay.setAttribute('data-d2-modal-overlay', 'config')
  closeModalDomOverlay(configOverlay)
  configOverlay.addEventListener('click', (ev) => {
    const target = ev.target
    if (target === configOverlay) {
      ctx.closeConfigModal()
    }
  })

  const configDialog = doc.createElement('div')
  configDialog.id = 'd2-config-modal'
  configDialog.className = 'd2-toolbar-modal'
  configDialog.setAttribute('role', 'dialog')
  configDialog.setAttribute('aria-modal', 'true')
  configDialog.setAttribute('aria-labelledby', 'd2-config-modal-title')

  const configHeader = doc.createElement('div')
  configHeader.className = 'd2-toolbar-modal__header'
  const configTitle = doc.createElement('h2')
  configTitle.id = 'd2-config-modal-title'
  configTitle.className = 'd2-toolbar-modal__title'
  const configCloseBtn = doc.createElement('button')
  configCloseBtn.type = 'button'
  configCloseBtn.id = 'd2-config-modal-close'
  configCloseBtn.className = 'd2-toolbar-modal__close'
  configCloseBtn.addEventListener('click', () => {
    ctx.closeConfigModal()
  })
  configHeader.appendChild(configTitle)
  configHeader.appendChild(configCloseBtn)

  const configSubtitle = doc.createElement('p')
  configSubtitle.id = 'd2-config-modal-subtitle'
  configSubtitle.className = 'd2-toolbar-modal__subtitle'

  const configBody = doc.createElement('div')
  configBody.className = 'd2-toolbar-modal__body'

  // Config Row 1: Display Mode (Fullscreen / Windowed)
  const displayRow = doc.createElement('div')
  displayRow.className = 'd2-toolbar-modal__row'
  const displayModeLabel = doc.createElement('span')
  displayModeLabel.id = 'd2-config-fullscreen-label'
  displayModeLabel.className = 'd2-toolbar-modal__row-label'
  const fullscreenBtn = doc.createElement('button')
  fullscreenBtn.type = 'button'
  fullscreenBtn.id = 'd2-toolbar-fullscreen-btn'
  fullscreenBtn.className = 'd2-toolbar__btn'
  const fullscreenBtnIcon = doc.createElement('span')
  fullscreenBtnIcon.className = 'd2-toolbar__btn-icon'
  fullscreenBtnIcon.setAttribute('aria-hidden', 'true')
  const fullscreenBtnLabel = doc.createElement('span')
  fullscreenBtnLabel.className = 'd2-toolbar__btn-label'
  fullscreenBtn.appendChild(fullscreenBtnIcon)
  fullscreenBtn.appendChild(fullscreenBtnLabel)
  ctx.fullscreen = ctx.createFullscreenController(doc)
  fullscreenBtn.addEventListener('click', () => {
    ctx.fullscreen?.toggle()
  })
  displayRow.appendChild(displayModeLabel)
  displayRow.appendChild(fullscreenBtn)

  // Config Row 2: Resolution (#d2-toolbar-viewport-select)
  const viewportRow = doc.createElement('div')
  viewportRow.className = 'd2-toolbar-modal__row'
  const viewportLabel = doc.createElement('label')
  viewportLabel.id = 'd2-config-viewport-label'
  viewportLabel.className = 'd2-toolbar__label d2-toolbar-modal__row-label'
  viewportLabel.htmlFor = 'd2-toolbar-viewport-select'
  const viewportSelect = doc.createElement('select')
  viewportSelect.id = 'd2-toolbar-viewport-select'
  viewportSelect.className = 'd2-toolbar__select'
  viewportSelect.addEventListener('change', () => {
    ctx.setViewport(viewportSelect.value as ViewportResolution)
  })
  viewportRow.appendChild(viewportLabel)
  viewportRow.appendChild(viewportSelect)

  // Config Row 3: Frame Rate (#d2-toolbar-worldfps-select)
  const fpsRow = doc.createElement('div')
  fpsRow.className = 'd2-toolbar-modal__row'
  const fpsLabel = doc.createElement('label')
  fpsLabel.id = 'd2-config-fps-label'
  fpsLabel.className = 'd2-toolbar__label d2-toolbar-modal__row-label'
  fpsLabel.htmlFor = 'd2-toolbar-worldfps-select'
  const fpsSelect = doc.createElement('select')
  fpsSelect.id = 'd2-toolbar-worldfps-select'
  fpsSelect.className = 'd2-toolbar__select'
  for (const fps of [0, 60, 30] as const) {
    const opt = doc.createElement('option')
    opt.value = String(fps)
    opt.textContent = fps === 0 ? 'Native' : `${fps} FPS`
    fpsSelect.appendChild(opt)
  }
  fpsSelect.addEventListener('change', () => {
    ctx.store.set({ worldRenderFps: fpsSelect.value === '0' ? 0 : fpsSelect.value === '30' ? 30 : 60 })
  })
  fpsRow.appendChild(fpsLabel)
  fpsRow.appendChild(fpsSelect)

  // Config Row: Graphics Quality / performance mode (#d2-toolbar-graphics-select)
  const graphicsRow = doc.createElement('div')
  graphicsRow.className = 'd2-toolbar-modal__row'
  const graphicsLabel = doc.createElement('label')
  graphicsLabel.id = 'd2-config-graphics-label'
  graphicsLabel.className = 'd2-toolbar__label d2-toolbar-modal__row-label'
  graphicsLabel.htmlFor = 'd2-toolbar-graphics-select'
  const graphicsSelect = doc.createElement('select')
  graphicsSelect.id = 'd2-toolbar-graphics-select'
  graphicsSelect.className = 'd2-toolbar__select'
  for (const quality of VALID_GRAPHICS_QUALITIES) {
    const opt = doc.createElement('option')
    opt.value = quality
    graphicsSelect.appendChild(opt)
  }
  graphicsSelect.addEventListener('change', () => {
    ctx.store.set({ graphicsQuality: normalizeGraphicsQuality(graphicsSelect.value) })
  })
  graphicsRow.appendChild(graphicsLabel)
  graphicsRow.appendChild(graphicsSelect)

  // Config Row 4: Battle.net Server (#d2-config-server-row, #d2-toolbar-server-input, #d2-toolbar-server-apply-btn)
  const serverRow = doc.createElement('div')
  serverRow.id = 'd2-config-server-row'
  serverRow.className = 'd2-toolbar-modal__row'
  const serverLabel = doc.createElement('label')
  serverLabel.id = 'd2-config-server-label'
  serverLabel.className = 'd2-toolbar__label d2-toolbar-modal__row-label'
  serverLabel.htmlFor = 'd2-toolbar-server-input'

  const serverControls = doc.createElement('div')
  serverControls.className = 'd2-toolbar-modal__row-control'

  const serverInput = doc.createElement('input')
  serverInput.type = 'text'
  serverInput.id = 'd2-toolbar-server-input'
  serverInput.className = 'd2-toolbar-modal__input'
  serverInput.style.width = '180px'
  serverInput.setAttribute('maxlength', '120')
  serverInput.setAttribute('spellcheck', 'false')
  serverInput.setAttribute('autocomplete', 'off')
  serverInput.value = ctx.serverInputValue || ctx.store.get().serverHost

  const serverApplyBtn = doc.createElement('button')
  serverApplyBtn.type = 'button'
  serverApplyBtn.id = 'd2-toolbar-server-apply-btn'
  serverApplyBtn.className = 'd2-toolbar__btn'

  serverControls.appendChild(serverInput)
  serverControls.appendChild(serverApplyBtn)
  serverRow.appendChild(serverLabel)
  serverRow.appendChild(serverControls)

  const serverStatus = doc.createElement('div')
  serverStatus.id = 'd2-toolbar-server-status'
  serverStatus.className = 'd2-toolbar-modal__status d2-toolbar-modal__status--error'
  serverStatus.setAttribute('role', 'alert')
  serverStatus.hidden = true

  serverApplyBtn.addEventListener('click', () => {
    ctx.submitServerHost(serverInput.value)
  })
  serverInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault?.()
      ctx.submitServerHost(serverInput.value)
    }
  })
  serverInput.addEventListener('input', () => {
    ctx.serverInputValue = serverInput.value
    if (!ctx.serverInputValid) {
      ctx.serverInputValid = true
      serverStatus.hidden = true
      serverInput.style.borderColor = ''
      serverInput.style.boxShadow = ''
    }
  })

  // Config Row 5: Master Volume + Mute (#d2-toolbar-mute-btn, #d2-toolbar-volume-slider, #d2-toolbar-volume-value)
  const volumeRow = doc.createElement('div')
  volumeRow.className = 'd2-toolbar-modal__row'
  const volumeLabel = doc.createElement('label')
  volumeLabel.id = 'd2-config-volume-label'
  volumeLabel.className = 'd2-toolbar__label d2-toolbar-modal__row-label'
  volumeLabel.htmlFor = 'd2-toolbar-volume-slider'
  const volumeControls = doc.createElement('div')
  volumeControls.className = 'd2-toolbar-modal__volume-controls'

  const muteBtn = doc.createElement('button')
  muteBtn.type = 'button'
  muteBtn.id = 'd2-toolbar-mute-btn'
  muteBtn.className = 'd2-toolbar__btn'
  const muteBtnIcon = doc.createElement('span')
  muteBtnIcon.className = 'd2-toolbar__btn-icon'
  muteBtnIcon.setAttribute('aria-hidden', 'true')
  const muteBtnLabel = doc.createElement('span')
  muteBtnLabel.className = 'd2-toolbar__btn-label'
  muteBtn.appendChild(muteBtnIcon)
  muteBtn.appendChild(muteBtnLabel)
  muteBtn.addEventListener('click', () => {
    ctx.toggleAudioMuted()
  })

  const volumeSlider = doc.createElement('input')
  volumeSlider.type = 'range'
  volumeSlider.id = 'd2-toolbar-volume-slider'
  volumeSlider.className = 'd2-toolbar__slider'
  volumeSlider.setAttribute('min', '0')
  volumeSlider.setAttribute('max', '100')
  volumeSlider.setAttribute('step', '1')
  const onVolumeInput = (): void => {
    const pct = Number(volumeSlider.value)
    if (Number.isFinite(pct)) {
      ctx.setMasterVolume(pct / 100)
    }
  }
  volumeSlider.addEventListener('input', onVolumeInput)
  volumeSlider.addEventListener('change', onVolumeInput)

  const volumeValue = doc.createElement('span')
  volumeValue.id = 'd2-toolbar-volume-value'
  volumeValue.className = 'd2-toolbar__volume-value'

  volumeControls.appendChild(muteBtn)
  volumeControls.appendChild(volumeSlider)
  volumeControls.appendChild(volumeValue)
  volumeRow.appendChild(volumeLabel)
  volumeRow.appendChild(volumeControls)

  // Config Row 5: Asset Cache Clear (#d2-toolbar-cache-clear-btn)
  const cacheRow = doc.createElement('div')
  cacheRow.className = 'd2-toolbar-modal__row'
  const cacheRowLabel = doc.createElement('span')
  cacheRowLabel.id = 'd2-config-cache-label'
  cacheRowLabel.className = 'd2-toolbar-modal__row-label'
  const cacheClearBtn = doc.createElement('button')
  cacheClearBtn.type = 'button'
  cacheClearBtn.id = 'd2-toolbar-cache-clear-btn'
  cacheClearBtn.className = 'd2-toolbar__btn'
  const cacheClearBtnIcon = doc.createElement('span')
  cacheClearBtnIcon.className = 'd2-toolbar__btn-icon'
  cacheClearBtnIcon.setAttribute('aria-hidden', 'true')
  cacheClearBtnIcon.innerHTML = TOOLBAR_CACHE_CLEAR_ICON_SVG
  const cacheClearBtnLabel = doc.createElement('span')
  cacheClearBtnLabel.className = 'd2-toolbar__btn-label'
  cacheClearBtn.appendChild(cacheClearBtnIcon)
  cacheClearBtn.appendChild(cacheClearBtnLabel)
  cacheClearBtn.addEventListener('click', () => {
    void ctx.clearAssetCache()
  })
  cacheRow.appendChild(cacheRowLabel)
  cacheRow.appendChild(cacheClearBtn)

  // Config Row 6: Single-Tab Multibox (#1362 / #1363, default disabled)
  const multiboxRow = doc.createElement('div')
  multiboxRow.id = 'd2-config-multibox-row'
  multiboxRow.className = 'd2-toolbar-modal__row'
  const multiboxRowLabel = doc.createElement('span')
  multiboxRowLabel.id = 'd2-config-multibox-label'
  multiboxRowLabel.className = 'd2-toolbar-modal__row-label'
  const multiboxControls = doc.createElement('div')
  multiboxControls.className = 'd2-toolbar-modal__row-control'
  const multiboxToggleBtn = doc.createElement('button')
  multiboxToggleBtn.type = 'button'
  multiboxToggleBtn.id = 'd2-toolbar-multibox-btn'
  multiboxToggleBtn.className = 'd2-toolbar__btn'
  multiboxToggleBtn.addEventListener('click', () => {
    ctx.toggleMultiboxEnabled()
  })
  const multiboxAlertBtn = doc.createElement('button')
  multiboxAlertBtn.type = 'button'
  multiboxAlertBtn.id = 'd2-toolbar-multibox-alert-btn'
  multiboxAlertBtn.className = 'd2-toolbar__btn'
  multiboxAlertBtn.addEventListener('click', () => {
    ctx.toggleMultiboxAlertSoundEnabled()
  })
  multiboxControls.appendChild(multiboxToggleBtn)
  multiboxControls.appendChild(multiboxAlertBtn)
  multiboxRow.appendChild(multiboxRowLabel)
  multiboxRow.appendChild(multiboxControls)

  configBody.appendChild(displayRow)
  configBody.appendChild(viewportRow)
  configBody.appendChild(fpsRow)
  configBody.appendChild(graphicsRow)
  ctx.configBodyEl = configBody
  if (ctx.isMobileEnvironment) {
    mountMobileConfigRows(ctx, doc)
  }
  configBody.appendChild(serverRow)
  configBody.appendChild(serverStatus)
  configBody.appendChild(volumeRow)
  configBody.appendChild(multiboxRow)
  configBody.appendChild(cacheRow)

  configDialog.appendChild(configHeader)
  configDialog.appendChild(configSubtitle)
  configDialog.appendChild(configBody)
  configOverlay.appendChild(configDialog)

  ctx.configOverlayEl = configOverlay
  ctx.configTitleEl = configTitle
  ctx.configSubtitleEl = configSubtitle
  ctx.configCloseBtnEl = configCloseBtn
  ctx.displayModeLabelEl = displayModeLabel
  ctx.viewportLabelEl = viewportLabel
  ctx.viewportSelectEl = viewportSelect
  ctx.fpsLabelEl = fpsLabel
  ctx.worldFpsSelectEl = fpsSelect
  ctx.graphicsLabelEl = graphicsLabel
  ctx.graphicsSelectEl = graphicsSelect
  ctx.volumeLabelEl = volumeLabel
  ctx.muteBtnEl = muteBtn
  ctx.muteBtnIconEl = muteBtnIcon
  ctx.muteBtnLabelEl = muteBtnLabel
  ctx.volumeSliderEl = volumeSlider
  ctx.volumeValueEl = volumeValue
  ctx.cacheRowLabelEl = cacheRowLabel
  ctx.fullscreenBtnEl = fullscreenBtn
  ctx.fullscreenBtnIconEl = fullscreenBtnIcon
  ctx.fullscreenBtnLabelEl = fullscreenBtnLabel
  ctx.cacheClearBtnEl = cacheClearBtn
  ctx.cacheClearBtnIconEl = cacheClearBtnIcon
  ctx.cacheClearBtnLabelEl = cacheClearBtnLabel
  ctx.serverRowEl = serverRow
  ctx.serverLabelEl = serverLabel
  ctx.serverInputEl = serverInput
  ctx.serverApplyBtnEl = serverApplyBtn
  ctx.serverStatusEl = serverStatus
  ctx.multiboxRowLabelEl = multiboxRowLabel
  ctx.multiboxToggleBtnEl = multiboxToggleBtn
  ctx.multiboxAlertBtnEl = multiboxAlertBtn
  return configOverlay
}

export function mountBugModal(ctx: ToolbarContext, doc: Document): HTMLElement {
  // Modal 2: Bug Report Modal (#d2-bug-modal-overlay)
  const bugOverlay = doc.createElement('div')
  bugOverlay.id = 'd2-bug-modal-overlay'
  bugOverlay.className = 'd2-toolbar-modal-overlay'
  bugOverlay.setAttribute('data-d2-modal-overlay', 'bug-report')
  closeModalDomOverlay(bugOverlay)
  bugOverlay.addEventListener('click', (ev) => {
    const target = ev.target
    if (target === bugOverlay) {
      ctx.closeBugModal()
    }
  })

  const bugDialog = doc.createElement('div')
  bugDialog.id = 'd2-bug-modal'
  bugDialog.className = 'd2-toolbar-modal'
  bugDialog.setAttribute('role', 'dialog')
  bugDialog.setAttribute('aria-modal', 'true')
  bugDialog.setAttribute('aria-labelledby', 'd2-bug-modal-title')

  const bugHeader = doc.createElement('div')
  bugHeader.className = 'd2-toolbar-modal__header'
  const bugTitle = doc.createElement('h2')
  bugTitle.id = 'd2-bug-modal-title'
  bugTitle.className = 'd2-toolbar-modal__title'
  const bugCloseBtn = doc.createElement('button')
  bugCloseBtn.type = 'button'
  bugCloseBtn.id = 'd2-bug-modal-close'
  bugCloseBtn.className = 'd2-toolbar-modal__close'
  bugCloseBtn.addEventListener('click', () => {
    ctx.closeBugModal()
  })
  bugHeader.appendChild(bugTitle)
  bugHeader.appendChild(bugCloseBtn)

  const bugSubtitle = doc.createElement('p')
  bugSubtitle.id = 'd2-bug-modal-subtitle'
  bugSubtitle.className = 'd2-toolbar-modal__subtitle'

  const bugBody = doc.createElement('div')
  bugBody.className = 'd2-toolbar-modal__body'

  const titleField = doc.createElement('div')
  titleField.className = 'd2-toolbar-modal__field'
  const bugTitleLabel = doc.createElement('label')
  bugTitleLabel.id = 'd2-bug-title-label'
  bugTitleLabel.className = 'd2-toolbar__label d2-toolbar-modal__row-label'
  bugTitleLabel.htmlFor = 'd2-bug-title-input'
  const bugTitleInput = doc.createElement('input')
  bugTitleInput.type = 'text'
  bugTitleInput.id = 'd2-bug-title-input'
  bugTitleInput.className = 'd2-toolbar-modal__input'
  bugTitleInput.setAttribute('maxlength', '120')
  titleField.appendChild(bugTitleLabel)
  titleField.appendChild(bugTitleInput)

  const categoryField = doc.createElement('div')
  categoryField.className = 'd2-toolbar-modal__field'
  const bugCategoryLabel = doc.createElement('label')
  bugCategoryLabel.id = 'd2-bug-category-label'
  bugCategoryLabel.className = 'd2-toolbar__label d2-toolbar-modal__row-label'
  bugCategoryLabel.htmlFor = 'd2-bug-category-select'
  const bugCategorySelect = doc.createElement('select')
  bugCategorySelect.id = 'd2-bug-category-select'
  bugCategorySelect.className = 'd2-toolbar__select d2-toolbar-modal__select'
  for (const cat of BUG_REPORT_CATEGORIES) {
    const opt = doc.createElement('option')
    opt.value = cat
    bugCategorySelect.appendChild(opt)
  }
  bugCategorySelect.value = 'gameplay'
  categoryField.appendChild(bugCategoryLabel)
  categoryField.appendChild(bugCategorySelect)

  const descField = doc.createElement('div')
  descField.className = 'd2-toolbar-modal__field'
  const bugDescLabel = doc.createElement('label')
  bugDescLabel.id = 'd2-bug-desc-label'
  bugDescLabel.className = 'd2-toolbar__label d2-toolbar-modal__row-label'
  bugDescLabel.htmlFor = 'd2-bug-desc-input'
  const bugDescInput = doc.createElement('textarea')
  bugDescInput.id = 'd2-bug-desc-input'
  bugDescInput.className = 'd2-toolbar-modal__textarea'
  bugDescInput.setAttribute('rows', '4')
  bugDescInput.setAttribute('maxlength', '4000')
  descField.appendChild(bugDescLabel)
  descField.appendChild(bugDescInput)

  const bugStatusMsg = doc.createElement('div')
  bugStatusMsg.id = 'd2-bug-status-msg'
  bugStatusMsg.className = 'd2-toolbar-modal__status'
  bugStatusMsg.setAttribute('role', 'status')
  bugStatusMsg.hidden = true

  bugBody.appendChild(titleField)
  bugBody.appendChild(categoryField)
  bugBody.appendChild(descField)
  bugBody.appendChild(bugStatusMsg)

  const bugFooter = doc.createElement('div')
  bugFooter.className = 'd2-toolbar-modal__footer'
  const bugCancelBtn = doc.createElement('button')
  bugCancelBtn.type = 'button'
  bugCancelBtn.id = 'd2-bug-cancel-btn'
  bugCancelBtn.className = 'd2-toolbar__btn'
  bugCancelBtn.addEventListener('click', () => {
    ctx.closeBugModal()
  })
  const bugSubmitBtn = doc.createElement('button')
  bugSubmitBtn.type = 'button'
  bugSubmitBtn.id = 'd2-bug-submit-btn'
  bugSubmitBtn.className = 'd2-toolbar__btn d2-toolbar__btn--primary'
  bugSubmitBtn.addEventListener('click', () => {
    void ctx.submitBugReport()
  })
  bugFooter.appendChild(bugCancelBtn)
  bugFooter.appendChild(bugSubmitBtn)

  bugDialog.appendChild(bugHeader)
  bugDialog.appendChild(bugSubtitle)
  bugDialog.appendChild(bugBody)
  bugDialog.appendChild(bugFooter)
  bugOverlay.appendChild(bugDialog)

  ctx.bugOverlayEl = bugOverlay
  ctx.bugTitleEl = bugTitle
  ctx.bugSubtitleEl = bugSubtitle
  ctx.bugCloseBtnEl = bugCloseBtn
  ctx.bugTitleLabelEl = bugTitleLabel
  ctx.bugTitleInputEl = bugTitleInput
  ctx.bugCategoryLabelEl = bugCategoryLabel
  ctx.bugCategorySelectEl = bugCategorySelect
  ctx.bugDescLabelEl = bugDescLabel
  ctx.bugDescInputEl = bugDescInput
  ctx.bugStatusMsgEl = bugStatusMsg
  ctx.bugCancelBtnEl = bugCancelBtn
  ctx.bugSubmitBtnEl = bugSubmitBtn
  return bugOverlay
}

export function mountMobileConfigRows(ctx: ToolbarContext, doc: Document): void {
  const configBody = ctx.configBodyEl
  if (!configBody || ctx.hudLayoutRowEl || ctx.joystickModeRowEl) return

  // Config Row 3b: Touch HUD Layout (#d2-config-hud-layout-row, #d2-toolbar-hud-layout-select)
  const hudLayoutRow = doc.createElement('div')
  hudLayoutRow.id = 'd2-config-hud-layout-row'
  hudLayoutRow.className = 'd2-toolbar-modal__row'
  const hudLayoutLabel = doc.createElement('label')
  hudLayoutLabel.id = 'd2-config-hud-layout-label'
  hudLayoutLabel.className = 'd2-toolbar__label d2-toolbar-modal__row-label'
  hudLayoutLabel.htmlFor = 'd2-toolbar-hud-layout-select'
  const hudLayoutSelect = doc.createElement('select')
  hudLayoutSelect.id = 'd2-toolbar-hud-layout-select'
  hudLayoutSelect.className = 'd2-toolbar__select'
  for (const mode of VALID_HUD_LAYOUT_MODES) {
    const opt = doc.createElement('option')
    opt.value = mode
    hudLayoutSelect.appendChild(opt)
  }
  hudLayoutSelect.value = ctx.store.get().hudLayoutMode ?? DEFAULT_HUD_LAYOUT_MODE
  hudLayoutSelect.addEventListener('change', () => {
    ctx.setHudLayoutMode(hudLayoutSelect.value as HudLayoutMode)
  })
  hudLayoutRow.appendChild(hudLayoutLabel)
  hudLayoutRow.appendChild(hudLayoutSelect)

  // Config Row 3c: Left Joystick Mode (#d2-config-joystick-mode-row, #d2-toolbar-joystick-mode-select)
  const joystickModeRow = doc.createElement('div')
  joystickModeRow.id = 'd2-config-joystick-mode-row'
  joystickModeRow.className = 'd2-toolbar-modal__row'
  const joystickModeLabel = doc.createElement('label')
  joystickModeLabel.id = 'd2-config-joystick-mode-label'
  joystickModeLabel.className = 'd2-toolbar__label d2-toolbar-modal__row-label'
  joystickModeLabel.htmlFor = 'd2-toolbar-joystick-mode-select'
  const joystickModeSelect = doc.createElement('select')
  joystickModeSelect.id = 'd2-toolbar-joystick-mode-select'
  joystickModeSelect.className = 'd2-toolbar__select'
  for (const mode of VALID_MOBILE_JOYSTICK_MODES) {
    const opt = doc.createElement('option')
    opt.value = mode
    joystickModeSelect.appendChild(opt)
  }
  joystickModeSelect.value =
    ctx.store.get().mobileJoystickMode ?? DEFAULT_MOBILE_JOYSTICK_MODE
  joystickModeSelect.addEventListener('change', () => {
    ctx.setMobileJoystickMode(joystickModeSelect.value as MobileJoystickMode)
  })
  joystickModeRow.appendChild(joystickModeLabel)
  joystickModeRow.appendChild(joystickModeSelect)

  const anchor =
    ctx.serverRowEl && ctx.serverRowEl.parentNode === configBody ? ctx.serverRowEl : null
  if (anchor && typeof configBody.insertBefore === 'function') {
    configBody.insertBefore(hudLayoutRow, anchor)
    configBody.insertBefore(joystickModeRow, anchor)
  } else {
    configBody.appendChild(hudLayoutRow)
    configBody.appendChild(joystickModeRow)
  }

  ctx.hudLayoutRowEl = hudLayoutRow
  ctx.hudLayoutLabelEl = hudLayoutLabel
  ctx.hudLayoutSelectEl = hudLayoutSelect
  ctx.joystickModeRowEl = joystickModeRow
  ctx.joystickModeLabelEl = joystickModeLabel
  ctx.joystickModeSelectEl = joystickModeSelect
}

export function unmountMobileConfigRows(ctx: ToolbarContext): void {
  if (ctx.hudLayoutRowEl) {
    if (ctx.hudLayoutRowEl.parentNode) {
      ctx.hudLayoutRowEl.parentNode.removeChild(ctx.hudLayoutRowEl)
    } else if (typeof ctx.hudLayoutRowEl.remove === 'function') {
      ctx.hudLayoutRowEl.remove()
    }
  }
  if (ctx.joystickModeRowEl) {
    if (ctx.joystickModeRowEl.parentNode) {
      ctx.joystickModeRowEl.parentNode.removeChild(ctx.joystickModeRowEl)
    } else if (typeof ctx.joystickModeRowEl.remove === 'function') {
      ctx.joystickModeRowEl.remove()
    }
  }
  ctx.hudLayoutRowEl = null
  ctx.hudLayoutLabelEl = null
  ctx.hudLayoutSelectEl = null
  ctx.joystickModeRowEl = null
  ctx.joystickModeLabelEl = null
  ctx.joystickModeSelectEl = null
}
