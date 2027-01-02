/**
 * Toolbar root DOM mounting and dynamic plugin contribution rendering helpers.
 */

import { getGameLang } from '../i18n/lang.ts'
import {
  resolveLocalizedText,
  type ToolbarContributionHandle,
  type ToolbarContributionPatch,
} from '../plugin-host/api.ts'
import type { ToolbarContributionSpec } from '../plugin-host/plugin-host-context.ts'
import {
  TOOLBAR_BUG_ICON_SVG,
  TOOLBAR_CONFIG_ICON_SVG,
  TOOLBAR_LANG_ICON_SVG,
  TOOLBAR_PLUGINS_ICON_SVG,
  TOOLBAR_QQ_GROUP,
  TOOLBAR_QQ_ICON_SVG,
  TOOLBAR_REFRESH_ICON_SVG,
} from './toolbar-constants.ts'
import type { ContributionEntry, ToolbarContext } from './toolbar-context.ts'
import { mountBugModal, mountConfigModal } from './toolbar-modals.ts'

const DROP_BADGE_PATTERN =
  /^(掉落\s+|Drops\s+)(绿\d+|S:\d+)(\s*·\s*)(金\d+|U:\d+)(\s*·\s*)(符\d+|R:\d+)$/

export function resolveDefaultContributionIcon(
  _domId: string,
  explicitIconSvg?: string,
): string | undefined {
  // Core stays plugin-agnostic (arch Rule 9): plugins supply their own `iconSvg`; no per-plugin-ID fallbacks here.
  if (explicitIconSvg && explicitIconSvg.trim().length > 0) {
    return explicitIconSvg
  }
  return undefined
}

export function renderContributionLabel(labelEl: HTMLElement, label: string): void {
  const match = typeof document !== 'undefined' ? DROP_BADGE_PATTERN.exec(label) : null
  if (match && typeof document !== 'undefined' && typeof document.createElement === 'function') {
    labelEl.textContent = ''
    const segments: ReadonlyArray<{ readonly cls: string; readonly text: string }> = [
      { cls: 'd2-toolbar__drop-prefix', text: match[1]! },
      { cls: 'd2-toolbar__drop-set', text: match[2]! },
      { cls: 'd2-toolbar__drop-sep', text: match[3]! },
      { cls: 'd2-toolbar__drop-unique', text: match[4]! },
      { cls: 'd2-toolbar__drop-sep', text: match[5]! },
      { cls: 'd2-toolbar__drop-rune', text: match[6]! },
    ]
    for (const seg of segments) {
      const span = document.createElement('span')
      span.className = seg.cls
      span.textContent = seg.text
      labelEl.appendChild(span)
    }
    return
  }
  labelEl.textContent = label
}

export function addToolbarContribution(
  ctx: ToolbarContext,
  spec: ToolbarContributionSpec,
): ToolbarContributionHandle {
  const existing = ctx.contributions.get(spec.domId)

  let el: HTMLElement | null = null
  let iconEl: HTMLElement | null = null
  let labelEl: HTMLElement | null = null
  let selectEl: HTMLSelectElement | null = null

  if (typeof document !== 'undefined' && ctx.pluginSlotEl) {
    const lang = ctx.store.get().lang || getGameLang()
    const label = resolveLocalizedText(spec.label, lang)
    const tooltip = spec.tooltip ? resolveLocalizedText(spec.tooltip, lang) : label
    if (spec.kind === 'link' || spec.kind === 'button') {
      const node =
        spec.kind === 'link' ? document.createElement('a') : document.createElement('button')
      node.id = spec.domId
      node.className = 'd2-toolbar__btn'
      if (spec.kind === 'link') {
        const link = node as HTMLAnchorElement
        link.href = spec.href
        link.target = '_blank'
        link.rel = 'noopener'
      } else {
        const btn = node as HTMLButtonElement
        btn.type = 'button'
        btn.addEventListener('click', () => {
          spec.onClick()
        })
      }
      node.title = tooltip
      const resolvedIcon = resolveDefaultContributionIcon(spec.domId, spec.iconSvg)
      if (resolvedIcon) {
        const iconSpan = document.createElement('span')
        iconSpan.className = 'd2-toolbar__btn-icon'
        iconSpan.setAttribute('aria-hidden', 'true')
        iconSpan.innerHTML = resolvedIcon
        node.appendChild(iconSpan)
        iconEl = iconSpan
      }
      const lblSpan = document.createElement('span')
      lblSpan.className = 'd2-toolbar__btn-label'
      renderContributionLabel(lblSpan, label)
      node.appendChild(lblSpan)
      labelEl = lblSpan
      el = node
    } else {
      const group = document.createElement('div')
      group.id = spec.domId
      group.className = 'd2-toolbar__group'

      const lbl = document.createElement('label')
      lbl.className = 'd2-toolbar__label'
      lbl.htmlFor = spec.selectDomId
      lbl.textContent = label

      const sel = document.createElement('select')
      sel.id = spec.selectDomId
      sel.className = 'd2-toolbar__select'
      for (const optSpec of spec.options) {
        const opt = document.createElement('option')
        opt.value = optSpec.value
        opt.textContent = resolveLocalizedText(optSpec.label, lang)
        sel.appendChild(opt)
      }
      sel.value = spec.getValue()
      sel.addEventListener('change', () => {
        spec.onChange(sel.value)
      })

      group.appendChild(lbl)
      group.appendChild(sel)
      el = group
      labelEl = lbl
      selectEl = sel
    }
    if (existing?.el && existing.el.parentNode === ctx.pluginSlotEl) {
      if (typeof ctx.pluginSlotEl.replaceChild === 'function') {
        ctx.pluginSlotEl.replaceChild(el, existing.el)
      } else {
        const children = (ctx.pluginSlotEl as unknown as { children?: HTMLElement[] }).children
        const idx = Array.isArray(children) ? children.indexOf(existing.el) : -1
        if (idx >= 0 && Array.isArray(children)) {
          ;(existing.el as unknown as { parentNode: HTMLElement | null }).parentNode = null
          ;(el as unknown as { parentNode: HTMLElement | null }).parentNode = ctx.pluginSlotEl
          children[idx] = el
        } else {
          existing.el.remove()
          ctx.pluginSlotEl.appendChild(el)
        }
      }
    } else {
      existing?.el?.remove()
      ctx.pluginSlotEl.appendChild(el)
    }
  } else if (existing) {
    existing.el?.remove()
  }

  const entry: ContributionEntry = { spec, el, iconEl, labelEl, selectEl }
  ctx.contributions.set(spec.domId, entry)

  const dispose = (): void => {
    const current = ctx.contributions.get(spec.domId)
    if (current === entry) {
      current.el?.remove()
      ctx.contributions.delete(spec.domId)
    }
  }

  const update = (patch: ToolbarContributionPatch): void => {
    const current = ctx.contributions.get(spec.domId)
    if (!current) return
    current.spec = {
      ...current.spec,
      ...(patch.label !== undefined ? { label: patch.label } : {}),
      ...(patch.tooltip !== undefined ? { tooltip: patch.tooltip } : {}),
      ...(patch.iconSvg !== undefined && current.spec.kind !== 'select'
        ? { iconSvg: patch.iconSvg }
        : {}),
    }
    ctx.syncDom()
  }

  return Object.assign(dispose, {
    dispose,
    update,
  })
}

export function mountToolbarDom(ctx: ToolbarContext, container: HTMLElement | null): void {
  const doc = document
  ctx.ensureStyles(doc)
  const root = doc.createElement('header')
  root.id = 'd2-toolbar'
  root.className = 'd2-toolbar'

  // Far Left 0: QQ Group info & click-to-copy button (#d2-toolbar-qq-btn)
  const qqBtn = doc.createElement('button')
  qqBtn.type = 'button'
  qqBtn.id = 'd2-toolbar-qq-btn'
  qqBtn.className = 'd2-toolbar__btn d2-toolbar__qq-btn'
  qqBtn.setAttribute('data-copy', TOOLBAR_QQ_GROUP)
  const qqBtnIcon = doc.createElement('span')
  qqBtnIcon.className = 'd2-toolbar__btn-icon'
  qqBtnIcon.setAttribute('aria-hidden', 'true')
  qqBtnIcon.innerHTML = TOOLBAR_QQ_ICON_SVG
  const qqBtnLabel = doc.createElement('span')
  qqBtnLabel.id = 'd2-toolbar-qq-label'
  qqBtnLabel.className = 'd2-toolbar__btn-label'
  qqBtn.appendChild(qqBtnIcon)
  qqBtn.appendChild(qqBtnLabel)
  qqBtn.addEventListener('click', () => {
    void ctx.copyQqGroup()
  })

  // Far Left: Plugins management button ([🧩 插件]) + Plugin Contribution Slot
  const pluginsBtn = doc.createElement('button')
  pluginsBtn.type = 'button'
  pluginsBtn.id = 'd2-toolbar-plugins-btn'
  pluginsBtn.className = 'd2-toolbar__btn'
  pluginsBtn.disabled = !ctx.pluginsReady
  const pluginsBtnIcon = doc.createElement('span')
  pluginsBtnIcon.className = 'd2-toolbar__btn-icon'
  pluginsBtnIcon.setAttribute('aria-hidden', 'true')
  pluginsBtnIcon.innerHTML = TOOLBAR_PLUGINS_ICON_SVG
  const pluginsBtnLabel = doc.createElement('span')
  pluginsBtnLabel.className = 'd2-toolbar__btn-label'
  pluginsBtn.appendChild(pluginsBtnIcon)
  pluginsBtn.appendChild(pluginsBtnLabel)
  pluginsBtn.addEventListener('click', () => {
    if (!ctx.pluginsReady) return
    ctx.closeModals()
    ctx.callbacks.onPluginsToggle?.()
  })

  const pluginSlot = doc.createElement('div')
  pluginSlot.id = 'd2-toolbar-plugin-slot'
  pluginSlot.className = 'd2-toolbar__group'

  // Far Right: Connection Status + Divider + 3 Icon Buttons (Language, Config, Bug Report)
  const rightContainer = doc.createElement('div')
  rightContainer.id = 'd2-toolbar-right'
  rightContainer.className = 'd2-toolbar__right'

  const statusGroup = doc.createElement('div')
  statusGroup.className = 'd2-toolbar__group'

  const statusBadge = doc.createElement('div')
  statusBadge.id = 'd2-toolbar-status'
  statusBadge.className = 'd2-toolbar__status'
  const dot = doc.createElement('span')
  dot.id = 'd2-toolbar-status-dot'
  dot.className = 'd2-toolbar__status-dot d2-toolbar__status-dot--disconnected'
  const statusText = doc.createElement('span')
  statusText.id = 'd2-toolbar-status-text'
  const rttText = doc.createElement('span')
  rttText.id = 'd2-toolbar-rtt'
  rttText.className = 'd2-toolbar__rtt'
  statusBadge.appendChild(dot)
  statusBadge.appendChild(statusText)
  statusBadge.appendChild(rttText)
  statusGroup.appendChild(statusBadge)

  const divider = doc.createElement('div')
  divider.className = 'd2-toolbar__divider'
  divider.setAttribute('role', 'separator')

  const actionsGroup = doc.createElement('div')
  actionsGroup.id = 'd2-toolbar-actions'
  actionsGroup.className = 'd2-toolbar__group d2-toolbar__actions'

  // Icon Button 0: Refresh Display & Resync Position (#d2-toolbar-refresh-btn)
  const refreshBtn = doc.createElement('button')
  refreshBtn.type = 'button'
  refreshBtn.id = 'd2-toolbar-refresh-btn'
  refreshBtn.className = 'd2-toolbar__btn d2-toolbar__btn--icon'
  refreshBtn.setAttribute('data-d2-toolbar-action', 'refresh')
  const refreshBtnIcon = doc.createElement('span')
  refreshBtnIcon.className = 'd2-toolbar__btn-icon'
  refreshBtnIcon.setAttribute('aria-hidden', 'true')
  refreshBtnIcon.innerHTML = TOOLBAR_REFRESH_ICON_SVG
  refreshBtn.appendChild(refreshBtnIcon)
  refreshBtn.addEventListener('click', () => {
    ctx.triggerRefresh()
  })

  // Icon Button 1: Language Toggle (#d2-toolbar-lang-btn)
  const langBtn = doc.createElement('button')
  langBtn.type = 'button'
  langBtn.id = 'd2-toolbar-lang-btn'
  langBtn.className = 'd2-toolbar__btn d2-toolbar__btn--icon'
  const langBtnIcon = doc.createElement('span')
  langBtnIcon.className = 'd2-toolbar__btn-icon'
  langBtnIcon.setAttribute('aria-hidden', 'true')
  langBtnIcon.innerHTML = TOOLBAR_LANG_ICON_SVG
  const langBtnBadge = doc.createElement('span')
  langBtnBadge.id = 'd2-toolbar-lang-badge'
  langBtnBadge.className = 'd2-toolbar__lang-badge'
  langBtn.appendChild(langBtnIcon)
  langBtn.appendChild(langBtnBadge)
  langBtn.addEventListener('click', () => {
    ctx.toggleLanguage()
  })

  // Icon Button 2: Config Modal Toggle (#d2-toolbar-config-btn)
  const configBtn = doc.createElement('button')
  configBtn.type = 'button'
  configBtn.id = 'd2-toolbar-config-btn'
  configBtn.className = 'd2-toolbar__btn d2-toolbar__btn--icon'
  configBtn.setAttribute('aria-haspopup', 'dialog')
  configBtn.setAttribute('aria-expanded', 'false')
  const configBtnIcon = doc.createElement('span')
  configBtnIcon.className = 'd2-toolbar__btn-icon'
  configBtnIcon.setAttribute('aria-hidden', 'true')
  configBtnIcon.innerHTML = TOOLBAR_CONFIG_ICON_SVG
  configBtn.appendChild(configBtnIcon)
  configBtn.addEventListener('click', () => {
    ctx.toggleConfigModal()
  })

  // Icon Button 3: Bug Report Modal Toggle (#d2-toolbar-bug-btn)
  const bugBtn = doc.createElement('button')
  bugBtn.type = 'button'
  bugBtn.id = 'd2-toolbar-bug-btn'
  bugBtn.className = 'd2-toolbar__btn d2-toolbar__btn--icon'
  bugBtn.setAttribute('aria-haspopup', 'dialog')
  bugBtn.setAttribute('aria-expanded', 'false')
  const bugBtnIcon = doc.createElement('span')
  bugBtnIcon.className = 'd2-toolbar__btn-icon'
  bugBtnIcon.setAttribute('aria-hidden', 'true')
  bugBtnIcon.innerHTML = TOOLBAR_BUG_ICON_SVG
  bugBtn.appendChild(bugBtnIcon)
  bugBtn.addEventListener('click', () => {
    ctx.toggleBugModal()
  })

  actionsGroup.appendChild(refreshBtn)
  actionsGroup.appendChild(langBtn)
  actionsGroup.appendChild(configBtn)
  actionsGroup.appendChild(bugBtn)

  // Multibox Tab Slot (#d2-multibox-slot, hidden when multiboxEnabled === false)
  const multiboxSlot = doc.createElement('div')
  multiboxSlot.id = 'd2-multibox-slot'
  multiboxSlot.className = 'd2-toolbar__group d2-toolbar__multibox-slot'
  multiboxSlot.hidden = !(ctx.store.get().multiboxEnabled ?? false)

  rightContainer.appendChild(multiboxSlot)
  rightContainer.appendChild(statusGroup)
  rightContainer.appendChild(divider)
  rightContainer.appendChild(actionsGroup)

  const configOverlay = mountConfigModal(ctx, doc)
  const bugOverlay = mountBugModal(ctx, doc)

  // Diagnostic Banner
  const diagBanner = doc.createElement('div')
  diagBanner.id = 'd2-toolbar-diag-banner'
  diagBanner.className = 'd2-toolbar__diag'
  diagBanner.hidden = true

  root.appendChild(qqBtn)
  root.appendChild(pluginsBtn)
  root.appendChild(pluginSlot)
  root.appendChild(rightContainer)
  root.appendChild(configOverlay)
  root.appendChild(bugOverlay)
  root.appendChild(diagBanner)

  ctx.ensureCompareDocumentPositionShim(root)

  if (container) {
    container.innerHTML = ''
    container.appendChild(root)
  }

  ctx.rootEl = root
  ctx.statusDotEl = dot
  ctx.statusTextEl = statusText
  ctx.rttTextEl = rttText
  ctx.refreshBtnEl = refreshBtn
  ctx.refreshBtnIconEl = refreshBtnIcon
  ctx.langBtnEl = langBtn
  ctx.langBtnIconEl = langBtnIcon
  ctx.langBtnBadgeEl = langBtnBadge
  ctx.configBtnEl = configBtn
  ctx.configBtnIconEl = configBtnIcon
  ctx.bugBtnEl = bugBtn
  ctx.bugBtnIconEl = bugBtnIcon
  ctx.multiboxSlotEl = multiboxSlot

  ctx.qqBtnEl = qqBtn
  ctx.qqBtnIconEl = qqBtnIcon
  ctx.qqBtnLabelEl = qqBtnLabel

  ctx.pluginsBtnEl = pluginsBtn
  ctx.pluginsBtnLabelEl = pluginsBtnLabel
  ctx.pluginSlotEl = pluginSlot
  ctx.diagBannerEl = diagBanner

  ctx.syncDom()
}
