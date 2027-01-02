/**
 * Toolbar DOM synchronization helper.
 */

import { tToolbar } from '../i18n/lang.ts'
import { resolveLocalizedText } from '../plugin-host/api.ts'
import {
  DEFAULT_HUD_LAYOUT_MODE,
  DEFAULT_MOBILE_JOYSTICK_MODE,
  VALID_HUD_LAYOUT_MODES,
  VALID_MOBILE_JOYSTICK_MODES,
} from '../settings/client-settings.ts'
import { normalizeGraphicsQuality } from '../settings/graphics-quality.ts'
import { formatCacheBytesMb } from '../sw/register.ts'
import { closeModalDomOverlay, openModalDomOverlay } from '../ui/dom-overlay.ts'
import { formatViewportLabel } from '../view/viewport-profile.ts'
import {
  BUG_REPORT_CATEGORIES,
  TOOLBAR_BUG_ICON_SVG,
  TOOLBAR_CACHE_CLEAR_ICON_SVG,
  TOOLBAR_CONFIG_ICON_SVG,
  TOOLBAR_FULLSCREEN_ENTER_ICON_SVG,
  TOOLBAR_FULLSCREEN_EXIT_ICON_SVG,
  TOOLBAR_LANG_ICON_SVG,
  TOOLBAR_QQ_ICON_SVG,
  TOOLBAR_REFRESH_ICON_SVG,
  TOOLBAR_VOLUME_MUTE_ICON_SVG,
  TOOLBAR_VOLUME_ON_ICON_SVG,
} from './toolbar-constants.ts'
import type { ToolbarContext } from './toolbar-context.ts'
import { renderContributionLabel, resolveDefaultContributionIcon } from './toolbar-dom.ts'

interface ModalSyncCache {
  configOverlayEl: HTMLElement | null
  configOverlayOpen: boolean | null
  configSynced: boolean
  configLang: string
  configSettings: object | null
  configServerInputValue: string
  configServerInputValid: boolean
  configDiagMsg: string | null | undefined
  configAllowedViewports: readonly string[] | null
  configAllowedViewportsLen: number
  configFsActive: boolean
  configFsSupported: boolean
  configCacheClearedFlash: boolean
  configCacheUsageBytes: number
  configIsMobile: boolean
  configHudLayoutLabelEl: HTMLElement | null
  configJoystickModeLabelEl: HTMLElement | null
  bugOverlayEl: HTMLElement | null
  bugOverlayOpen: boolean | null
  bugSynced: boolean
  bugLang: string
  bugSubmitting: boolean
  bugStatusKind: string
  bugStatusMsg: string
}

const lastSvgKeyByEl = new WeakMap<HTMLElement, string>()
const lastContributionLabelByEl = new WeakMap<HTMLElement, string>()
const modalSyncCacheByCtx = new WeakMap<ToolbarContext, ModalSyncCache>()

function getModalSyncCache(ctx: ToolbarContext): ModalSyncCache {
  let cache = modalSyncCacheByCtx.get(ctx)
  if (cache === undefined) {
    cache = {
      configOverlayEl: null,
      configOverlayOpen: null,
      configSynced: false,
      configLang: '',
      configSettings: null,
      configServerInputValue: '',
      configServerInputValid: true,
      configDiagMsg: undefined,
      configAllowedViewports: null,
      configAllowedViewportsLen: -1,
      configFsActive: false,
      configFsSupported: false,
      configCacheClearedFlash: false,
      configCacheUsageBytes: -1,
      configIsMobile: false,
      configHudLayoutLabelEl: null,
      configJoystickModeLabelEl: null,
      bugOverlayEl: null,
      bugOverlayOpen: null,
      bugSynced: false,
      bugLang: '',
      bugSubmitting: false,
      bugStatusKind: '',
      bugStatusMsg: '',
    }
    modalSyncCacheByCtx.set(ctx, cache)
  }
  return cache
}

function setText(el: { textContent: string | null }, value: string): void {
  if (el.textContent !== value) {
    el.textContent = value
  }
}

function setHtmlSvg(el: HTMLElement, key: string, svg: string): void {
  if (el.dataset !== undefined) {
    if (el.dataset.svgKey === key) return
    el.dataset.svgKey = key
    el.innerHTML = svg
    return
  }
  if (lastSvgKeyByEl.get(el) === key) return
  lastSvgKeyByEl.set(el, key)
  el.innerHTML = svg
}

function setAttr(el: HTMLElement, name: string, value: string): void {
  if (typeof el.getAttribute === 'function' && el.getAttribute(name) === value) return
  el.setAttribute(name, value)
}

function setClass(el: HTMLElement, value: string): void {
  if (el.className !== value) {
    el.className = value
  }
}

function setTitle(el: HTMLElement, value: string): void {
  if (el.title !== value) {
    el.title = value
  }
}

function setHidden(el: HTMLElement, value: boolean): void {
  if (el.hidden !== value) {
    el.hidden = value
  }
}

function setDisabled(el: { disabled: boolean }, value: boolean): void {
  if (el.disabled !== value) {
    el.disabled = value
  }
}

function setValue(el: { value: string }, value: string): void {
  if (el.value !== value) {
    el.value = value
  }
}

export function syncToolbarDom(ctx: ToolbarContext): void {
  if (!ctx.rootEl) return
  const snap = ctx.getSnapshot()
  const lang = snap.settings.lang

  if (ctx.statusDotEl) {
    setClass(ctx.statusDotEl, `d2-toolbar__status-dot d2-toolbar__status-dot--${snap.connection.phase}`)
  }
  if (ctx.statusTextEl) {
    setText(ctx.statusTextEl, snap.statusLabel)
  }
  if (ctx.rttTextEl) {
    setText(ctx.rttTextEl, snap.rttLabel)
    setHidden(ctx.rttTextEl, snap.rttLabel === '')
  }
  if (ctx.qqBtnEl) {
    const qqTitle = tToolbar('toolbar.qq.title', lang)
    setTitle(ctx.qqBtnEl, qqTitle)
    setAttr(ctx.qqBtnEl, 'aria-label', qqTitle)
    if (ctx.qqBtnIconEl) {
      setHtmlSvg(ctx.qqBtnIconEl, 'qq', TOOLBAR_QQ_ICON_SVG)
    }
    if (ctx.qqBtnLabelEl && ctx.qqCopiedTimeoutId === null) {
      setText(ctx.qqBtnLabelEl, tToolbar('toolbar.qq.label', lang))
    }
  }
  if (ctx.pluginsBtnEl) {
    const baseLabel = tToolbar('toolbar.plugins.open', lang)
    const fullLabel = ctx.pluginsHasWarning ? `${baseLabel} ⚠` : baseLabel
    setDisabled(ctx.pluginsBtnEl, !ctx.pluginsReady)
    if (ctx.pluginsBtnLabelEl) {
      setText(ctx.pluginsBtnLabelEl, fullLabel)
    } else {
      setText(ctx.pluginsBtnEl, fullLabel)
    }
    setTitle(ctx.pluginsBtnEl, baseLabel)
    setAttr(ctx.pluginsBtnEl, 'aria-expanded', ctx.pluginsMenuOpen ? 'true' : 'false')
    setAttr(ctx.pluginsBtnEl, 'aria-haspopup', 'dialog')
    let cls = 'd2-toolbar__btn'
    if (ctx.pluginsMenuOpen) cls += ' d2-toolbar__btn--active'
    if (ctx.pluginsHasWarning) cls += ' d2-toolbar__btn--warn'
    setClass(ctx.pluginsBtnEl, cls)
  }
  for (const entry of ctx.contributions.values()) {
    if (!entry.el) continue
    const spec = entry.spec
    const label = resolveLocalizedText(spec.label, lang)
    if (spec.kind === 'select') {
      if (entry.labelEl) {
        setText(entry.labelEl, label)
      }
      if (entry.selectEl && typeof document !== 'undefined') {
        const currentOpts = entry.selectEl.options
        let needsRebuild = currentOpts.length !== spec.options.length
        if (!needsRebuild) {
          for (let idx = 0; idx < spec.options.length; idx += 1) {
            if (currentOpts[idx]?.value !== spec.options[idx]?.value) {
              needsRebuild = true
              break
            }
          }
        }
        if (needsRebuild) {
          entry.selectEl.innerHTML = ''
          for (const optSpec of spec.options) {
            const opt = document.createElement('option')
            opt.value = optSpec.value
            opt.textContent = resolveLocalizedText(optSpec.label, lang)
            entry.selectEl.appendChild(opt)
          }
        } else {
          for (let idx = 0; idx < spec.options.length; idx += 1) {
            const optSpec = spec.options[idx]!
            const optEl = currentOpts[idx]
            if (optEl) {
              setText(optEl, resolveLocalizedText(optSpec.label, lang))
            }
          }
        }
        setValue(entry.selectEl, spec.getValue())
      }
    } else {
      const tooltip = spec.tooltip ? resolveLocalizedText(spec.tooltip, lang) : label
      const resolvedIcon = resolveDefaultContributionIcon(spec.domId, spec.iconSvg)
      if (entry.iconEl && resolvedIcon) {
        setHtmlSvg(entry.iconEl, resolvedIcon, resolvedIcon)
      }
      if (entry.labelEl) {
        const reattached = entry.labelEl.parentNode !== entry.el
        if (reattached) {
          entry.el.textContent = ''
          if (entry.iconEl && resolvedIcon) {
            entry.el.appendChild(entry.iconEl)
          }
          entry.el.appendChild(entry.labelEl)
        }
        if (reattached || lastContributionLabelByEl.get(entry.labelEl) !== label) {
          lastContributionLabelByEl.set(entry.labelEl, label)
          renderContributionLabel(entry.labelEl, label)
        }
      } else {
        setText(entry.el, label)
      }
      setTitle(entry.el, tooltip)
    }
  }

  // Right Icon Buttons: Refresh, Language, Config, Bug Report
  if (ctx.refreshBtnEl) {
    const refreshTitle = tToolbar('toolbar.refresh.title', lang)
    if (ctx.refreshBtnIconEl) {
      setHtmlSvg(ctx.refreshBtnIconEl, 'refresh', TOOLBAR_REFRESH_ICON_SVG)
    }
    setTitle(ctx.refreshBtnEl, refreshTitle)
    setAttr(ctx.refreshBtnEl, 'aria-label', refreshTitle)
  }
  if (ctx.langBtnEl) {
    const langTitle = tToolbar('toolbar.lang.toggle', lang)
    const badgeText = lang === 'en' ? tToolbar('toolbar.lang.en', lang) : tToolbar('toolbar.lang.zh', lang)
    if (ctx.langBtnIconEl) {
      setHtmlSvg(ctx.langBtnIconEl, 'lang', TOOLBAR_LANG_ICON_SVG)
    }
    if (ctx.langBtnBadgeEl) {
      setText(ctx.langBtnBadgeEl, badgeText)
    }
    setTitle(ctx.langBtnEl, langTitle)
    setAttr(ctx.langBtnEl, 'aria-label', langTitle)
    setAttr(ctx.langBtnEl, 'data-lang', lang)
  }
  if (ctx.configBtnEl) {
    const cfgTitle = tToolbar('toolbar.config.open', lang)
    if (ctx.configBtnIconEl) {
      setHtmlSvg(ctx.configBtnIconEl, 'config', TOOLBAR_CONFIG_ICON_SVG)
    }
    setTitle(ctx.configBtnEl, cfgTitle)
    setAttr(ctx.configBtnEl, 'aria-label', cfgTitle)
    setAttr(ctx.configBtnEl, 'aria-expanded', ctx.configModalOpen ? 'true' : 'false')
    setClass(
      ctx.configBtnEl,
      ctx.configModalOpen
        ? 'd2-toolbar__btn d2-toolbar__btn--icon d2-toolbar__btn--active'
        : 'd2-toolbar__btn d2-toolbar__btn--icon',
    )
  }
  if (ctx.bugBtnEl) {
    const bugTitle = tToolbar('toolbar.bug.open', lang)
    if (ctx.bugBtnIconEl) {
      setHtmlSvg(ctx.bugBtnIconEl, 'bug', TOOLBAR_BUG_ICON_SVG)
    }
    setTitle(ctx.bugBtnEl, bugTitle)
    setAttr(ctx.bugBtnEl, 'aria-label', bugTitle)
    setAttr(ctx.bugBtnEl, 'aria-expanded', ctx.bugModalOpen ? 'true' : 'false')
    setClass(
      ctx.bugBtnEl,
      ctx.bugModalOpen
        ? 'd2-toolbar__btn d2-toolbar__btn--icon d2-toolbar__btn--active'
        : 'd2-toolbar__btn d2-toolbar__btn--icon',
    )
  }

  const multiboxEnabled = Boolean(snap.settings.multiboxEnabled)
  if (ctx.multiboxSlotEl) {
    setHidden(ctx.multiboxSlotEl, !multiboxEnabled)
  }

  const cache = getModalSyncCache(ctx)

  // Config Modal Sync (skip hidden modal DOM updates unless its inputs changed or it opens)
  const configOverlayChanged = cache.configOverlayEl !== (ctx.configOverlayEl ?? null)
  if (ctx.configOverlayEl) {
    if (
      configOverlayChanged ||
      cache.configOverlayOpen !== ctx.configModalOpen ||
      ctx.configOverlayEl.hidden !== !ctx.configModalOpen
    ) {
      if (ctx.configModalOpen) {
        openModalDomOverlay(ctx.configOverlayEl)
      } else {
        closeModalDomOverlay(ctx.configOverlayEl)
      }
      cache.configOverlayEl = ctx.configOverlayEl
      cache.configOverlayOpen = ctx.configModalOpen
    }
  }
  const fsActive = ctx.fullscreen?.isActive() ?? false
  const fsSupported = ctx.fullscreen?.isSupported() ?? false
  const configInputsChanged =
    !cache.configSynced ||
    configOverlayChanged ||
    cache.configLang !== lang ||
    cache.configSettings !== snap.settings ||
    cache.configServerInputValue !== ctx.serverInputValue ||
    cache.configServerInputValid !== ctx.serverInputValid ||
    cache.configDiagMsg !== ctx.connection.diagnosticMessage ||
    cache.configAllowedViewports !== ctx.allowedViewports ||
    cache.configAllowedViewportsLen !== ctx.allowedViewports.length ||
    cache.configFsActive !== fsActive ||
    cache.configFsSupported !== fsSupported ||
    cache.configCacheClearedFlash !== ctx.cacheClearedFlash ||
    cache.configCacheUsageBytes !== ctx.cacheUsageBytes ||
    cache.configIsMobile !== ctx.isMobileEnvironment ||
    cache.configHudLayoutLabelEl !== (ctx.hudLayoutLabelEl ?? null) ||
    cache.configJoystickModeLabelEl !== (ctx.joystickModeLabelEl ?? null)
  if (ctx.configModalOpen || configInputsChanged) {
    cache.configSynced = true
    cache.configLang = lang
    cache.configSettings = snap.settings
    cache.configServerInputValue = ctx.serverInputValue
    cache.configServerInputValid = ctx.serverInputValid
    cache.configDiagMsg = ctx.connection.diagnosticMessage
    cache.configAllowedViewports = ctx.allowedViewports
    cache.configAllowedViewportsLen = ctx.allowedViewports.length
    cache.configFsActive = fsActive
    cache.configFsSupported = fsSupported
    cache.configCacheClearedFlash = ctx.cacheClearedFlash
    cache.configCacheUsageBytes = ctx.cacheUsageBytes
    cache.configIsMobile = ctx.isMobileEnvironment
    cache.configHudLayoutLabelEl = ctx.hudLayoutLabelEl ?? null
    cache.configJoystickModeLabelEl = ctx.joystickModeLabelEl ?? null

    if (ctx.configTitleEl) {
      setText(ctx.configTitleEl, tToolbar('toolbar.config.title', lang))
    }
    if (ctx.configSubtitleEl) {
      setText(ctx.configSubtitleEl, tToolbar('toolbar.config.subtitle', lang))
    }
    if (ctx.configCloseBtnEl) {
      setText(ctx.configCloseBtnEl, tToolbar('toolbar.config.close', lang))
    }
    if (ctx.displayModeLabelEl) {
      setText(ctx.displayModeLabelEl, tToolbar('toolbar.config.displayMode', lang))
    }
    if (ctx.viewportLabelEl) {
      setText(ctx.viewportLabelEl, tToolbar('toolbar.viewport.label', lang))
    }
    if (ctx.fpsLabelEl) {
      setText(ctx.fpsLabelEl, tToolbar('toolbar.config.fps', lang))
    }
    if (ctx.worldFpsSelectEl) {
      const opts = ctx.worldFpsSelectEl.options
      for (let i = 0; i < opts.length; i += 1) {
        const opt = opts[i]
        if (opt) {
          setText(opt, opt.value === '0' ? (lang === 'zh' ? '原生' : 'Native') : `${opt.value} FPS`)
        }
      }
    }
    if (ctx.graphicsLabelEl) {
      setText(ctx.graphicsLabelEl, tToolbar('toolbar.config.graphics', lang))
    }
    if (ctx.graphicsSelectEl) {
      const opts = ctx.graphicsSelectEl.options
      for (let i = 0; i < opts.length; i += 1) {
        const opt = opts[i]
        if (opt) {
          const quality = normalizeGraphicsQuality(opt.value)
          setText(opt, tToolbar(`toolbar.config.graphics.${quality}`, lang))
        }
      }
    }
    if (ctx.hudLayoutLabelEl) {
      setText(ctx.hudLayoutLabelEl, tToolbar('toolbar.config.hudLayout', lang))
    }
    if (ctx.hudLayoutSelectEl) {
      const opts = ctx.hudLayoutSelectEl.options
      for (let i = 0; i < VALID_HUD_LAYOUT_MODES.length; i += 1) {
        const mode = VALID_HUD_LAYOUT_MODES[i]!
        const optEl = opts[i]
        if (optEl) {
          setText(optEl, tToolbar(`toolbar.config.hudLayout.${mode}` as const, lang))
        }
      }
      setValue(ctx.hudLayoutSelectEl, snap.settings.hudLayoutMode ?? DEFAULT_HUD_LAYOUT_MODE)
    }
    if (ctx.joystickModeLabelEl) {
      setText(ctx.joystickModeLabelEl, tToolbar('toolbar.config.joystickMode', lang))
    }
    if (ctx.joystickModeSelectEl) {
      const opts = ctx.joystickModeSelectEl.options
      for (let i = 0; i < VALID_MOBILE_JOYSTICK_MODES.length; i += 1) {
        const mode = VALID_MOBILE_JOYSTICK_MODES[i]!
        const optEl = opts[i]
        if (optEl) {
          setText(optEl, tToolbar(`toolbar.config.joystickMode.${mode}` as const, lang))
        }
      }
      setValue(
        ctx.joystickModeSelectEl,
        snap.settings.mobileJoystickMode ?? DEFAULT_MOBILE_JOYSTICK_MODE,
      )
    }
    if (ctx.serverLabelEl) {
      setText(ctx.serverLabelEl, tToolbar('toolbar.server.label', lang))
    }
    if (ctx.serverApplyBtnEl) {
      setText(ctx.serverApplyBtnEl, tToolbar('toolbar.server.apply', lang))
    }
    if (ctx.serverInputEl) {
      const serverVal = ctx.serverInputValue || snap.settings.serverHost
      if (typeof document !== 'undefined' && document.activeElement !== ctx.serverInputEl) {
        setValue(ctx.serverInputEl, serverVal)
      }
      setAttr(ctx.serverInputEl, 'placeholder', tToolbar('toolbar.server.placeholder', lang))
      setTitle(ctx.serverInputEl, serverVal)
      const nextBorder = !ctx.serverInputValid ? '#e74c3c' : ''
      const nextShadow = !ctx.serverInputValid ? '0 0 6px rgba(231, 76, 60, 0.4)' : ''
      if (ctx.serverInputEl.style.borderColor !== nextBorder) {
        ctx.serverInputEl.style.borderColor = nextBorder
      }
      if (ctx.serverInputEl.style.boxShadow !== nextShadow) {
        ctx.serverInputEl.style.boxShadow = nextShadow
      }
    }
    if (ctx.serverStatusEl) {
      if (!ctx.serverInputValid && ctx.connection.diagnosticMessage) {
        setText(ctx.serverStatusEl, ctx.connection.diagnosticMessage)
        setHidden(ctx.serverStatusEl, false)
      } else {
        setText(ctx.serverStatusEl, '')
        setHidden(ctx.serverStatusEl, true)
      }
    }
    if (ctx.volumeLabelEl) {
      setText(ctx.volumeLabelEl, tToolbar('toolbar.config.volume', lang))
    }
    if (ctx.cacheRowLabelEl) {
      setText(ctx.cacheRowLabelEl, tToolbar('toolbar.config.cache', lang))
    }
    const multiboxAlertOn = snap.settings.multiboxAlertSoundEnabled ?? true
    if (ctx.multiboxRowLabelEl) {
      setText(ctx.multiboxRowLabelEl, tToolbar('toolbar.config.multibox', lang))
    }
    if (ctx.multiboxToggleBtnEl) {
      const label = tToolbar(
        multiboxEnabled ? 'toolbar.config.multiboxOn' : 'toolbar.config.multiboxOff',
        lang,
      )
      setText(ctx.multiboxToggleBtnEl, label)
      setTitle(ctx.multiboxToggleBtnEl, label)
      setAttr(ctx.multiboxToggleBtnEl, 'aria-pressed', multiboxEnabled ? 'true' : 'false')
      setClass(
        ctx.multiboxToggleBtnEl,
        multiboxEnabled ? 'd2-toolbar__btn d2-toolbar__btn--active' : 'd2-toolbar__btn',
      )
    }
    if (ctx.multiboxAlertBtnEl) {
      setHidden(ctx.multiboxAlertBtnEl, !multiboxEnabled)
      const alertLabel = tToolbar(
        multiboxAlertOn ? 'toolbar.config.multiboxAlertOn' : 'toolbar.config.multiboxAlertOff',
        lang,
      )
      setText(ctx.multiboxAlertBtnEl, alertLabel)
      setTitle(ctx.multiboxAlertBtnEl, alertLabel)
      setAttr(ctx.multiboxAlertBtnEl, 'aria-pressed', multiboxAlertOn ? 'true' : 'false')
      setClass(
        ctx.multiboxAlertBtnEl,
        multiboxAlertOn ? 'd2-toolbar__btn d2-toolbar__btn--active' : 'd2-toolbar__btn',
      )
    }
    if (ctx.viewportSelectEl && typeof document !== 'undefined') {
      const existingOpts = ctx.viewportSelectEl.options
      let needsRebuild = existingOpts.length !== ctx.allowedViewports.length
      if (!needsRebuild) {
        for (let idx = 0; idx < ctx.allowedViewports.length; idx += 1) {
          if (existingOpts[idx]?.value !== ctx.allowedViewports[idx]) {
            needsRebuild = true
            break
          }
        }
      }
      if (needsRebuild) {
        ctx.viewportSelectEl.innerHTML = ''
        for (const vp of ctx.allowedViewports) {
          const opt = document.createElement('option')
          opt.value = vp
          opt.textContent = formatViewportLabel(vp)
          ctx.viewportSelectEl.appendChild(opt)
        }
      }
      setValue(ctx.viewportSelectEl, snap.settings.viewport)
    }
    const graphicsQuality = normalizeGraphicsQuality(snap.settings.graphicsQuality)
    if (ctx.worldFpsSelectEl) {
      // The low preset locks 30 FPS without overwriting the user's own choice.
      const lockedFps = graphicsQuality === 'low'
      setValue(ctx.worldFpsSelectEl, lockedFps ? '30' : String(snap.settings.worldRenderFps))
      setDisabled(ctx.worldFpsSelectEl, lockedFps)
      setTitle(ctx.worldFpsSelectEl, lockedFps ? tToolbar('toolbar.config.graphics.lowHint', lang) : '')
    }
    if (ctx.graphicsSelectEl) {
      setValue(ctx.graphicsSelectEl, graphicsQuality)
    }
    if (ctx.muteBtnEl) {
      const muted = snap.settings.audioMuted
      const muteLabel = tToolbar(
        muted ? 'toolbar.config.muted' : 'toolbar.config.mute',
        lang,
      )
      if (ctx.muteBtnIconEl) {
        const iconMuted = muted || snap.settings.masterVolume <= 0
        setHtmlSvg(
          ctx.muteBtnIconEl,
          iconMuted ? 'vol-mute' : 'vol-on',
          iconMuted ? TOOLBAR_VOLUME_MUTE_ICON_SVG : TOOLBAR_VOLUME_ON_ICON_SVG,
        )
      }
      if (ctx.muteBtnLabelEl) {
        setText(ctx.muteBtnLabelEl, muteLabel)
      } else {
        setText(ctx.muteBtnEl, muteLabel)
      }
      setTitle(ctx.muteBtnEl, muteLabel)
      setAttr(ctx.muteBtnEl, 'aria-pressed', muted ? 'true' : 'false')
      setClass(
        ctx.muteBtnEl,
        muted ? 'd2-toolbar__btn d2-toolbar__btn--active' : 'd2-toolbar__btn',
      )
    }
    const volPct = Math.round(snap.settings.masterVolume * 100)
    if (ctx.volumeSliderEl) {
      setValue(ctx.volumeSliderEl, String(volPct))
    }
    if (ctx.volumeValueEl) {
      setText(ctx.volumeValueEl, snap.settings.audioMuted ? '0%' : `${volPct}%`)
    }
    if (ctx.fullscreenBtnEl) {
      const label = tToolbar(fsActive ? 'toolbar.fullscreen.exit' : 'toolbar.fullscreen.enter', lang)
      if (ctx.fullscreenBtnIconEl) {
        setHtmlSvg(
          ctx.fullscreenBtnIconEl,
          fsActive ? 'fs-exit' : 'fs-enter',
          fsActive ? TOOLBAR_FULLSCREEN_EXIT_ICON_SVG : TOOLBAR_FULLSCREEN_ENTER_ICON_SVG,
        )
      }
      if (ctx.fullscreenBtnLabelEl) {
        setText(ctx.fullscreenBtnLabelEl, label)
      } else {
        setText(ctx.fullscreenBtnEl, label)
      }
      setTitle(ctx.fullscreenBtnEl, label)
      setDisabled(ctx.fullscreenBtnEl, !fsSupported)
      setAttr(ctx.fullscreenBtnEl, 'aria-pressed', fsActive ? 'true' : 'false')
      setClass(
        ctx.fullscreenBtnEl,
        fsActive ? 'd2-toolbar__btn d2-toolbar__btn--active' : 'd2-toolbar__btn',
      )
    }
    if (ctx.cacheClearBtnEl) {
      let labelText: string
      if (ctx.cacheClearedFlash) {
        labelText = tToolbar('toolbar.cache.cleared', lang)
      } else {
        const baseLabel = tToolbar('toolbar.cache.clear', lang)
        labelText =
          ctx.cacheUsageBytes > 0
            ? `${baseLabel} (${formatCacheBytesMb(ctx.cacheUsageBytes)})`
            : baseLabel
      }
      if (ctx.cacheClearBtnIconEl) {
        setHtmlSvg(ctx.cacheClearBtnIconEl, 'cache-clear', TOOLBAR_CACHE_CLEAR_ICON_SVG)
      }
      if (ctx.cacheClearBtnLabelEl) {
        setText(ctx.cacheClearBtnLabelEl, labelText)
      } else {
        setText(ctx.cacheClearBtnEl, labelText)
      }
      setTitle(ctx.cacheClearBtnEl, labelText)
    }
  }

  // Bug Report Modal Sync (skip hidden modal DOM updates unless its inputs changed or it opens)
  const bugOverlayChanged = cache.bugOverlayEl !== (ctx.bugOverlayEl ?? null)
  if (ctx.bugOverlayEl) {
    if (
      bugOverlayChanged ||
      cache.bugOverlayOpen !== ctx.bugModalOpen ||
      ctx.bugOverlayEl.hidden !== !ctx.bugModalOpen
    ) {
      if (ctx.bugModalOpen) {
        openModalDomOverlay(ctx.bugOverlayEl)
      } else {
        closeModalDomOverlay(ctx.bugOverlayEl)
      }
      cache.bugOverlayEl = ctx.bugOverlayEl
      cache.bugOverlayOpen = ctx.bugModalOpen
    }
  }
  const bugInputsChanged =
    !cache.bugSynced ||
    bugOverlayChanged ||
    cache.bugLang !== lang ||
    cache.bugSubmitting !== ctx.bugSubmitting ||
    cache.bugStatusKind !== ctx.bugStatusState.kind ||
    cache.bugStatusMsg !== ctx.bugStatusState.message
  if (ctx.bugModalOpen || bugInputsChanged) {
    cache.bugSynced = true
    cache.bugLang = lang
    cache.bugSubmitting = ctx.bugSubmitting
    cache.bugStatusKind = ctx.bugStatusState.kind
    cache.bugStatusMsg = ctx.bugStatusState.message

    if (ctx.bugTitleEl) {
      setText(ctx.bugTitleEl, tToolbar('toolbar.bug.title', lang))
    }
    if (ctx.bugSubtitleEl) {
      setText(ctx.bugSubtitleEl, tToolbar('toolbar.bug.subtitle', lang))
    }
    if (ctx.bugCloseBtnEl) {
      setText(ctx.bugCloseBtnEl, tToolbar('toolbar.bug.close', lang))
    }
    if (ctx.bugTitleLabelEl) {
      setText(ctx.bugTitleLabelEl, tToolbar('toolbar.bug.titleLabel', lang))
    }
    if (ctx.bugTitleInputEl) {
      setAttr(ctx.bugTitleInputEl, 'placeholder', tToolbar('toolbar.bug.titlePlaceholder', lang))
    }
    if (ctx.bugCategoryLabelEl) {
      setText(ctx.bugCategoryLabelEl, tToolbar('toolbar.bug.categoryLabel', lang))
    }
    if (ctx.bugCategorySelectEl) {
      const opts = ctx.bugCategorySelectEl.options
      for (let i = 0; i < BUG_REPORT_CATEGORIES.length; i += 1) {
        const cat = BUG_REPORT_CATEGORIES[i]!
        const optEl = opts[i]
        if (optEl) {
          setText(optEl, tToolbar(`toolbar.bug.category.${cat}` as const, lang))
        }
      }
    }
    if (ctx.bugDescLabelEl) {
      setText(ctx.bugDescLabelEl, tToolbar('toolbar.bug.descLabel', lang))
    }
    if (ctx.bugDescInputEl) {
      setAttr(ctx.bugDescInputEl, 'placeholder', tToolbar('toolbar.bug.descPlaceholder', lang))
    }
    if (ctx.bugCancelBtnEl) {
      setText(ctx.bugCancelBtnEl, tToolbar('toolbar.bug.cancel', lang))
    }
    if (ctx.bugSubmitBtnEl) {
      setDisabled(ctx.bugSubmitBtnEl, ctx.bugSubmitting)
      setText(
        ctx.bugSubmitBtnEl,
        tToolbar(ctx.bugSubmitting ? 'toolbar.bug.submitting' : 'toolbar.bug.submit', lang),
      )
    }
    if (ctx.bugStatusMsgEl) {
      if (ctx.bugStatusState.kind === 'none' || !ctx.bugStatusState.message) {
        setHidden(ctx.bugStatusMsgEl, true)
        setText(ctx.bugStatusMsgEl, '')
        setClass(ctx.bugStatusMsgEl, 'd2-toolbar-modal__status')
      } else {
        setHidden(ctx.bugStatusMsgEl, false)
        setText(ctx.bugStatusMsgEl, ctx.bugStatusState.message)
        setClass(
          ctx.bugStatusMsgEl,
          ctx.bugStatusState.kind === 'ok'
            ? 'd2-toolbar-modal__status d2-toolbar-modal__status--ok'
            : 'd2-toolbar-modal__status d2-toolbar-modal__status--error',
        )
      }
    }
  }

  if (ctx.diagBannerEl) {
    if (snap.diagnosticBannerText) {
      setHidden(ctx.diagBannerEl, false)
      setText(ctx.diagBannerEl, snap.diagnosticBannerText)
      setClass(ctx.diagBannerEl, 'd2-toolbar__diag d2-toolbar__diag--visible')
    } else {
      setHidden(ctx.diagBannerEl, true)
      setText(ctx.diagBannerEl, '')
      setClass(ctx.diagBannerEl, 'd2-toolbar__diag')
    }
  }
}
