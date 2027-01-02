/**
 * Single-Player `.d2s` Character Save Editor Modal (`src/client/ui/single-player-save-editor-modal.ts`).
 *
 * Strictly Single-Player frontend-only modal allowing players on `char_select` (or from Save Manager
 * while not in-game) to edit a character's:
 * - Base attributes, level/experience, vitals, gold, progression/title, active difficulty/acts, HC/Exp/Revive
 * - 30 class skills in their authentic 3-tab × 6-row × 3-column 1.13c skill tree layout
 * - 3 difficulties × 39 Waypoints with quick unlock scope presets
 * - 3 difficulties × 27 Quests with exact join-callback-safe 1.13c stages, story presets,
 *   Akara Respec (Word 41), and Cow King (Word 4 bit 10)
 */

import {
  sanitizeD2sDownloadFilename,
  type BilingualMessage,
} from '../session/single-player-d2s.ts'
import {
  applyD2sEditorDraft,
  getEditorCharacterTitle,
  loadD2sEditorDraft,
  type D2sEditorApplyResult,
  type D2sEditorDraft,
} from '../session/single-player-d2s-editor.ts'
import { closeModalDomOverlay, openModalDomOverlay } from './dom-overlay.ts'
import { renderAttrsTab } from './save-editor/attrs-tab.ts'
import { renderQuestsTab } from './save-editor/quests-tab.ts'
import { ensureSaveEditorStyles } from './save-editor/save-editor-styles.ts'
import {
  CLASS_LABELS,
  SP_SAVE_EDITOR_OVERLAY_ID,
  type EditorTabId,
  type SaveEditorTabContext,
  type SaveEditorTabState,
  type SinglePlayerSaveEditorController,
  type SinglePlayerSaveEditorHost,
} from './save-editor/save-editor-types.ts'
import { renderSkillsTab } from './save-editor/skills-tab.ts'
import { renderWaypointsTab } from './save-editor/waypoints-tab.ts'

export {
  SP_SAVE_EDITOR_OVERLAY_ID,
  type SinglePlayerSaveEditorController,
  type SinglePlayerSaveEditorHost,
}

export function createSinglePlayerSaveEditorModal(
  host: SinglePlayerSaveEditorHost,
): SinglePlayerSaveEditorController {
  const doc = typeof document !== 'undefined' ? document : null

  let overlayEl: HTMLDivElement | null = null
  let dialogEl: HTMLDivElement | null = null
  let statusEl: HTMLDivElement | null = null
  let isOpenState = false
  let destroyed = false
  let activeCharName: string | null = null
  let originalBytes: Uint8Array | null = null
  let draft: D2sEditorDraft | null = null
  let saving = false
  let activeTab: EditorTabId = 'attrs'
  const tabState: SaveEditorTabState = {
    dirty: false,
    activeSkillTab: 0,
    activeWaypointDiff: 0,
    activeQuestDiff: 0,
    autoRecalcVitals: true,
    showRawQuestHex: false,
    feedback: null,
  }

  const isEn = (): boolean => host.getLang() === 'en'
  const t = (zh: string, en: string): string => (isEn() ? en : zh)
  const pick = (m: BilingualMessage): string => (isEn() ? m.en : m.zh)

  const markDirty = (): void => {
    tabState.dirty = true
    updateFooterStatus()
  }

  const compileCurrentDraft = (): D2sEditorApplyResult | null => {
    if (!draft) return null
    try {
      return applyD2sEditorDraft(draft)
    } catch {
      return null
    }
  }

  const updateFooterStatus = (): void => {
    if (!statusEl || !draft) return
    const compiled = compileCurrentDraft()
    if (compiled && compiled.ok) {
      statusEl.className = 'd2-sp-edit__status'
      statusEl.dataset['spEditStatus'] = 'ok'
      const warnText =
        compiled.warnings.length > 0 ? ` · ${pick(compiled.warnings[0]!)}` : ''
      statusEl.textContent = t(
        `1.13c .d2s 校验通过 (${compiled.byteLength.toLocaleString()} B · 校验和有效)${warnText}`,
        `1.13c .d2s valid (${compiled.byteLength.toLocaleString()} B · Checksum OK)${warnText}`,
      )
    } else {
      statusEl.className = 'd2-sp-edit__status d2-sp-edit__status--err'
      statusEl.dataset['spEditStatus'] = 'error'
      statusEl.textContent = t('.d2s 序列化校验失败', '.d2s serialization check failed')
    }
  }

  const handleGlobalKeydown = (ev: KeyboardEvent): void => {
    if (!isOpenState) return
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopImmediatePropagation()
      close()
    }
  }

  const mountDom = (): void => {
    if (!doc || !doc.body || overlayEl) return
    ensureSaveEditorStyles(doc)
    const existing = doc.getElementById(SP_SAVE_EDITOR_OVERLAY_ID)
    if (existing) existing.remove()

    const overlay = doc.createElement('div')
    overlay.id = SP_SAVE_EDITOR_OVERLAY_ID
    overlay.setAttribute('data-d2-modal-overlay', 'sp-save-editor')
    closeModalDomOverlay(overlay)
    overlay.addEventListener('mousedown', (ev) => {
      if (ev.target === overlay) {
        ev.preventDefault()
        close()
      }
    })
    // Isolate keyboard events so canvas hotkeys never fire while typing in inputs
    overlay.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        close()
        return
      }
      ev.stopPropagation()
    })
    overlay.addEventListener('keyup', (ev) => ev.stopPropagation())
    overlay.addEventListener('keypress', (ev) => ev.stopPropagation())

    const dialog = doc.createElement('div')
    dialog.className = 'd2-sp-edit__dialog'
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.addEventListener('mousedown', (ev) => ev.stopPropagation())
    overlay.appendChild(dialog)
    doc.body.appendChild(overlay)

    overlayEl = overlay
    dialogEl = dialog

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', handleGlobalKeydown, true)
    }
  }

  const handleSave = async (alsoDownload: boolean): Promise<void> => {
    if (!draft || !activeCharName || saving) return
    const compiled = compileCurrentDraft()
    if (!compiled || !compiled.ok) {
      tabState.feedback = {
        kind: 'err',
        text: t('存档编码校验失败，无法保存', 'Save encoding validation failed'),
      }
      renderModal()
      return
    }
    saving = true
    renderModal()
    try {
      const res = await host.saveEditedBytes(activeCharName, compiled.bytes)
      if (!res.ok) {
        tabState.feedback = {
          kind: 'err',
          text: res.error ?? t('保存修改失败', 'Failed to save changes'),
        }
        return
      }
      originalBytes = new Uint8Array(compiled.bytes)
      draft = loadD2sEditorDraft(originalBytes)
      tabState.dirty = false
      if (alsoDownload) {
        const fname = sanitizeD2sDownloadFilename(activeCharName)
        host.downloadFile(compiled.bytes, fname, 'application/octet-stream')
      }
      const msg: BilingualMessage = res.storageWarning
        ? {
            zh: `已保存 ${activeCharName}（注意：浏览器持久存储警告：${res.storageWarning}）`,
            en: `Saved ${activeCharName} (storage warning: ${res.storageWarning})`,
          }
        : alsoDownload
          ? {
              zh: `已保存并下载 ${activeCharName}.d2s（${compiled.byteLength.toLocaleString()} B）`,
              en: `Saved & downloaded ${activeCharName}.d2s (${compiled.byteLength.toLocaleString()} B)`,
            }
          : {
              zh: `已成功保存角色「${activeCharName}」的修改`,
              en: `Saved edits for "${activeCharName}"`,
            }
      tabState.feedback = { kind: 'ok', text: pick(msg) }
      host.onNotify?.(msg, 'green')
    } finally {
      saving = false
      renderModal()
    }
  }

  const renderModal = (): void => {
    if (!doc || !dialogEl) return
    dialogEl.innerHTML = ''
    statusEl = null

    if (!draft) {
      const loading = doc.createElement('div')
      loading.className = 'd2-sp-edit__body'
      loading.textContent = tabState.feedback?.text ?? t('正在读取角色存档...', 'Loading character save...')
      dialogEl.appendChild(loading)
      return
    }

    const d = draft
    const titleMsg = getEditorCharacterTitle(d)

    // Header
    const header = doc.createElement('div')
    header.className = 'd2-sp-edit__header'
    const heroMeta = doc.createElement('div')
    heroMeta.className = 'd2-sp-edit__hero-meta'

    const h2 = doc.createElement('h3')
    h2.className = 'd2-sp-edit__title'
    h2.textContent = t(`单机存档修改器 · ${d.name}`, `SP Save Editor · ${d.name}`)

    const spBadge = doc.createElement('span')
    spBadge.className = 'd2-sp-edit__badge d2-sp-edit__badge--sp'
    spBadge.textContent = t('仅单机', 'SP Only')

    const classBadge = doc.createElement('span')
    classBadge.className = 'd2-sp-edit__badge'
    classBadge.textContent = `Lv.${d.level} ${pick(CLASS_LABELS[d.classId])}`

    heroMeta.append(h2, spBadge, classBadge)

    if (titleMsg.en !== 'None') {
      const tBadge = doc.createElement('span')
      tBadge.className = 'd2-sp-edit__badge'
      tBadge.textContent = pick(titleMsg)
      heroMeta.appendChild(tBadge)
    }

    if (d.isHardcore) {
      const hcBadge = doc.createElement('span')
      hcBadge.className = 'd2-sp-edit__badge d2-sp-edit__badge--hc'
      hcBadge.textContent = d.isDead ? t('专家·已阵亡', 'HC · Dead') : t('专家模式', 'Hardcore')
      heroMeta.appendChild(hcBadge)
    }

    if (tabState.dirty) {
      const dirtyBadge = doc.createElement('span')
      dirtyBadge.className = 'd2-sp-edit__badge d2-sp-edit__badge--dirty'
      dirtyBadge.textContent = t('未保存更改', 'Unsaved')
      heroMeta.appendChild(dirtyBadge)
    }

    const closeBtn = doc.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'd2-sp-edit__btn'
    closeBtn.dataset['spEditClose'] = 'true'
    closeBtn.textContent = t('关闭 (Esc)', 'Close (Esc)')
    closeBtn.addEventListener('click', close)
    header.append(heroMeta, closeBtn)
    dialogEl.appendChild(header)

    // Primary 4 Tabs
    const tabBar = doc.createElement('div')
    tabBar.className = 'd2-sp-edit__tabs'
    const tabDefs: ReadonlyArray<{ readonly id: EditorTabId; readonly label: string }> = [
      { id: 'attrs', label: t('基础属性', 'Attributes') },
      { id: 'skills', label: t('技能树', 'Skills') },
      { id: 'waypoints', label: t('小站传送点', 'Waypoints') },
      { id: 'quests', label: t('任务进度', 'Quests') },
    ]
    for (const td of tabDefs) {
      const btn = doc.createElement('button')
      btn.type = 'button'
      btn.className = `d2-sp-edit__tab${activeTab === td.id ? ' d2-sp-edit__tab--active' : ''}`
      btn.dataset['spEditTab'] = td.id
      btn.textContent = td.label
      btn.addEventListener('click', () => {
        activeTab = td.id
        renderModal()
      })
      tabBar.appendChild(btn)
    }
    dialogEl.appendChild(tabBar)

    // Scrollable Body
    const body = doc.createElement('div')
    body.className = 'd2-sp-edit__body'

    const tabCtx: SaveEditorTabContext = {
      doc,
      state: tabState,
      t,
      pick,
      markDirty,
      renderModal,
    }

    if (tabState.feedback) {
      const fb = doc.createElement('div')
      fb.className = `d2-sp-edit__banner ${tabState.feedback.kind === 'ok' ? 'd2-sp-edit__banner--ok' : 'd2-sp-edit__banner--err'}`
      fb.textContent = tabState.feedback.text
      body.appendChild(fb)
    }

    if (activeTab === 'attrs') {
      renderAttrsTab(tabCtx, body, d)
    } else if (activeTab === 'skills') {
      renderSkillsTab(tabCtx, body, d)
    } else if (activeTab === 'waypoints') {
      renderWaypointsTab(tabCtx, body, d)
    } else {
      renderQuestsTab(tabCtx, body, d)
    }
    dialogEl.appendChild(body)

    // Sticky Footer
    const footer = doc.createElement('div')
    footer.className = 'd2-sp-edit__footer'

    statusEl = doc.createElement('div')
    statusEl.className = 'd2-sp-edit__status'
    updateFooterStatus()

    const actions = doc.createElement('div')
    actions.className = 'd2-sp-edit__footer-actions'

    const resetBtn = doc.createElement('button')
    resetBtn.type = 'button'
    resetBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--danger'
    resetBtn.dataset['spEditResetDraft'] = 'true'
    resetBtn.disabled = !tabState.dirty || saving || !originalBytes
    resetBtn.textContent = t('还原修改', 'Revert')
    resetBtn.addEventListener('click', () => {
      if (!originalBytes) return
      draft = loadD2sEditorDraft(originalBytes)
      tabState.dirty = false
      tabState.feedback = null
      renderModal()
    })

    const saveDlBtn = doc.createElement('button')
    saveDlBtn.type = 'button'
    saveDlBtn.className = 'd2-sp-edit__btn'
    saveDlBtn.dataset['spEditSaveDownload'] = 'true'
    saveDlBtn.disabled = saving
    saveDlBtn.textContent = t('保存并下载 (.d2s)', 'Save & Download')
    saveDlBtn.addEventListener('click', () => {
      void handleSave(true)
    })

    const saveBtn = doc.createElement('button')
    saveBtn.type = 'button'
    saveBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--primary'
    saveBtn.dataset['spEditSave'] = 'true'
    saveBtn.disabled = saving
    saveBtn.textContent = saving ? t('保存中...', 'Saving...') : t('保存修改', 'Save Changes')
    saveBtn.addEventListener('click', () => {
      void handleSave(false)
    })

    actions.append(resetBtn, saveDlBtn, saveBtn)
    footer.append(statusEl, actions)
    dialogEl.appendChild(footer)
  }

  const open = async (charName: string): Promise<void> => {
    if (destroyed || !host.isAvailable()) return
    const trimmed = charName.trim()
    if (!trimmed) return
    mountDom()
    if (!overlayEl) return
    host.closeOtherModals?.()

    activeCharName = trimmed
    draft = null
    originalBytes = null
    tabState.dirty = false
    saving = false
    tabState.feedback = null
    activeTab = 'attrs'
    tabState.activeSkillTab = 0
    isOpenState = true
    openModalDomOverlay(overlayEl)
    renderModal()

    try {
      const bytes = await host.loadSaveBytes(trimmed)
      if (!isOpenState || destroyed) return
      if (!bytes || bytes.byteLength === 0) {
        tabState.feedback = {
          kind: 'err',
          text: t(`未找到角色「${trimmed}」的本地存档`, `Save not found for "${trimmed}"`),
        }
        renderModal()
        return
      }
      originalBytes = new Uint8Array(bytes)
      draft = loadD2sEditorDraft(originalBytes)
      tabState.activeWaypointDiff = draft.activeDifficulty
      tabState.activeQuestDiff = draft.activeDifficulty
      renderModal()
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      tabState.feedback = {
        kind: 'err',
        text: t(`读取存档失败：${detail}`, `Failed to load save: ${detail}`),
      }
      renderModal()
    }
  }

  const close = (): void => {
    if (!isOpenState && !overlayEl) return
    isOpenState = false
    if (overlayEl) {
      closeModalDomOverlay(overlayEl)
    }
  }

  const refresh = (): void => {
    if (destroyed) return
    if (!host.isAvailable() && isOpenState) {
      close()
      return
    }
    if (isOpenState) {
      renderModal()
    }
  }

  const destroy = (): void => {
    if (destroyed) return
    destroyed = true
    close()
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', handleGlobalKeydown, true)
    }
    if (overlayEl && overlayEl.parentNode) {
      overlayEl.parentNode.removeChild(overlayEl)
    }
    overlayEl = null
    dialogEl = null
    statusEl = null
  }

  return {
    open,
    close,
    isOpen: () => isOpenState,
    refresh,
    getElement: () => overlayEl,
    destroy,
  }
}
