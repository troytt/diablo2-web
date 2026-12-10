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

import { getInventoryGoldLimit, STASH_GOLD_CAP } from '../../common/items/inventory-model.ts'
import { getExpThreshold113c, MAX_CHARACTER_LEVEL_113C } from '../../common/progression/experience-113c.ts'
import type { CharClassId } from '../../netproto/index.ts'
import type { GameLang } from '../i18n/lang.ts'
import {
  sanitizeD2sDownloadFilename,
  type BilingualMessage,
} from '../session/single-player-d2s.ts'
import {
  ACT_LABELS_113C,
  applyCharacterQuickPreset,
  applyD2sEditorDraft,
  applyDerivedVitalsToDraft,
  applyQuestStage,
  applyStoryProgressPreset,
  applyWaypointScopePreset,
  autoFillSkillPrerequisites,
  CLASS_ID_TO_EXP_NAME_113C,
  computeDerivedVitals113c,
  computeExpectedPointBudgets113c,
  countCompletedQuests,
  countUnlockedWaypoints,
  D2S_MAX_CORE_STAT_113C,
  D2S_MAX_EXPERIENCE_113C,
  D2S_MAX_SKILL_PTS_113C,
  D2S_MAX_STAT_PTS_113C,
  D2S_MAX_VITAL_DISPLAY_113C,
  D2S_STANDARD_SKILL_CAP_113C,
  D2S_UNLOCKED_SKILL_CAP,
  DIFFICULTY_LABELS_113C,
  EDITOR_WAYPOINTS_BY_ACT_113C,
  getAkaraRespecState,
  getCowKingKilled,
  getDraftSkillCap,
  getEditorCharacterTitle,
  getEditorClassSkillTabs,
  loadD2sEditorDraft,
  QUEST_EDITOR_BY_ACT_113C,
  resetDraftAttributes,
  resetDraftSkills,
  resolveQuestStageId113c,
  setActWaypoints,
  setAkaraRespecState,
  setAllSkillsLevel,
  setCowKingKilled,
  setDraftLevelWithExp,
  setSkillTabLevel,
  type ActIndex,
  type AkaraRespecState,
  type D2sEditorApplyResult,
  type D2sEditorDraft,
  type DifficultyIndex,
  type StoryProgressPreset,
  type WaypointScopePreset,
} from '../session/single-player-d2s-editor.ts'
import { closeModalDomOverlay, openModalDomOverlay } from './dom-overlay.ts'

export const SP_SAVE_EDITOR_OVERLAY_ID = 'd2-sp-save-editor-overlay'
const SP_SAVE_EDITOR_STYLE_ID = 'd2-sp-save-editor-style'

export interface SinglePlayerSaveEditorHost {
  readonly getLang: () => GameLang
  readonly isAvailable: () => boolean
  readonly loadSaveBytes: (charName: string) => Promise<Uint8Array | null>
  readonly saveEditedBytes: (
    charName: string,
    bytes: Uint8Array,
  ) => Promise<{
    readonly ok: boolean
    readonly storageWarning?: string | undefined
    readonly error?: string | undefined
  }>
  readonly downloadFile: (bytes: Uint8Array, filename: string, mimeType: string) => void
  readonly closeOtherModals?: (() => void) | undefined
  readonly onNotify?: ((msg: BilingualMessage, color: 'gold' | 'green' | 'red') => void) | undefined
}

export interface SinglePlayerSaveEditorController {
  open(charName: string): Promise<void>
  close(): void
  isOpen(): boolean
  refresh(): void
  getElement(): HTMLElement | null
  destroy(): void
}

type EditorTabId = 'attrs' | 'skills' | 'waypoints' | 'quests'

const CLASS_LABELS: Readonly<Record<CharClassId, BilingualMessage>> = {
  0: { zh: '亚马逊', en: 'Amazon' },
  1: { zh: '法师', en: 'Sorceress' },
  2: { zh: '死灵法师', en: 'Necromancer' },
  3: { zh: '圣骑士', en: 'Paladin' },
  4: { zh: '野蛮人', en: 'Barbarian' },
  5: { zh: '德鲁伊', en: 'Druid' },
  6: { zh: '刺客', en: 'Assassin' },
}

const EDITOR_CSS = `
#${SP_SAVE_EDITOR_OVERLAY_ID} {
  --se-bg: rgba(13, 10, 7, 0.975);
  --se-panel: rgba(23, 18, 12, 0.95);
  --se-card: rgba(31, 24, 16, 0.92);
  --se-input: rgba(9, 7, 5, 0.96);
  --se-line: rgba(164, 130, 72, 0.34);
  --se-line-strong: rgba(212, 172, 98, 0.68);
  --se-gold: #e2c179;
  --se-gold-hot: #ffe4a8;
  --se-ink: #eee4cf;
  --se-ink-dim: #a99b82;
  --se-green: #69e07a;
  --se-red: #ff8075;
  --se-blue: #8cb7ff;
  position: fixed;
  inset: 0;
  z-index: 10048;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 10px;
  background: rgba(0, 0, 0, 0.8);
  font-family: var(--font-body, "D2Formal436", "Noto Serif SC", Georgia, serif);
  color: var(--se-ink);
  box-sizing: border-box;
}

#${SP_SAVE_EDITOR_OVERLAY_ID}[hidden] {
  display: none;
}

#${SP_SAVE_EDITOR_OVERLAY_ID} *,
#${SP_SAVE_EDITOR_OVERLAY_ID} *::before,
#${SP_SAVE_EDITOR_OVERLAY_ID} *::after {
  box-sizing: border-box;
}

.d2-sp-edit__dialog {
  width: min(980px, 98vw);
  height: min(675px, calc(100vh - 20px));
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, rgba(24, 18, 12, 0.99), rgba(11, 8, 6, 0.99));
  border: 1px solid var(--se-line-strong);
  border-radius: 6px;
  box-shadow: 0 22px 64px rgba(0, 0, 0, 0.9), inset 0 0 0 1px rgba(255, 224, 150, 0.08);
  overflow: hidden;
}

.d2-sp-edit__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  background: linear-gradient(180deg, rgba(44, 32, 18, 0.95), rgba(22, 16, 10, 0.95));
  border-bottom: 1px solid var(--se-line);
  flex-shrink: 0;
}

.d2-sp-edit__hero-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.d2-sp-edit__title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--se-gold-hot);
  letter-spacing: 0.4px;
}

.d2-sp-edit__badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 3px;
  font-size: 11px;
  border: 1px solid var(--se-line);
  background: rgba(0, 0, 0, 0.35);
  color: var(--se-gold);
  white-space: nowrap;
}

.d2-sp-edit__badge--sp {
  color: var(--se-green);
  border-color: rgba(105, 224, 122, 0.45);
  background: rgba(24, 62, 30, 0.42);
}

.d2-sp-edit__badge--hc {
  color: var(--se-red);
  border-color: rgba(255, 128, 117, 0.5);
  background: rgba(88, 22, 18, 0.45);
}

.d2-sp-edit__badge--dirty {
  color: #ffd36a;
  border-color: rgba(255, 211, 106, 0.55);
  background: rgba(96, 64, 14, 0.45);
}

.d2-sp-edit__tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  background: rgba(17, 13, 9, 0.95);
  border-bottom: 1px solid var(--se-line);
  flex-shrink: 0;
  flex-wrap: wrap;
}

.d2-sp-edit__tab {
  padding: 6px 13px;
  border-radius: 4px;
  border: 1px solid var(--se-line);
  background: rgba(28, 22, 15, 0.85);
  color: var(--se-ink-dim);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s, color 0.12s;
}

.d2-sp-edit__tab:hover {
  color: var(--se-gold-hot);
  border-color: var(--se-line-strong);
}

.d2-sp-edit__tab--active {
  background: linear-gradient(180deg, rgba(110, 79, 32, 0.88), rgba(66, 46, 18, 0.92));
  border-color: var(--se-gold);
  color: var(--se-gold-hot);
}

.d2-sp-edit__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.d2-sp-edit__banner {
  padding: 7px 10px;
  border-radius: 4px;
  font-size: 12px;
  border: 1px solid var(--se-line);
  background: rgba(34, 26, 16, 0.88);
  color: var(--se-ink);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.d2-sp-edit__banner--ok {
  border-color: rgba(105, 224, 122, 0.5);
  background: rgba(20, 56, 26, 0.45);
  color: #b7f5bf;
}

.d2-sp-edit__banner--err {
  border-color: rgba(255, 128, 117, 0.55);
  background: rgba(86, 20, 18, 0.5);
  color: #ffb8b2;
}

.d2-sp-edit__toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 8px 10px;
  background: var(--se-panel);
  border: 1px solid var(--se-line);
  border-radius: 5px;
}

.d2-sp-edit__toolbar-label {
  font-size: 11.5px;
  color: var(--se-ink-dim);
  margin-right: 2px;
}

.d2-sp-edit__grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.d2-sp-edit__grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.d2-sp-edit__card {
  background: var(--se-panel);
  border: 1px solid var(--se-line);
  border-radius: 5px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.d2-sp-edit__card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(164, 130, 72, 0.22);
  flex-wrap: wrap;
}

.d2-sp-edit__card-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--se-gold);
}

.d2-sp-edit__field-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 10px;
}

.d2-sp-edit__field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.d2-sp-edit__field-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 11.5px;
  color: var(--se-ink-dim);
}

.d2-sp-edit__field-hint {
  font-size: 10.5px;
  color: #8f826a;
}

.d2-sp-edit__input,
.d2-sp-edit__select {
  width: 100%;
  min-width: 0;
  padding: 5px 8px;
  border-radius: 4px;
  border: 1px solid var(--se-line);
  background: var(--se-input);
  color: var(--se-ink);
  font: inherit;
  font-size: 12.5px;
}

.d2-sp-edit__input:focus,
.d2-sp-edit__select:focus {
  outline: none;
  border-color: var(--se-gold);
}

.d2-sp-edit__input-row {
  display: flex;
  align-items: center;
  gap: 5px;
}

.d2-sp-edit__check-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.d2-sp-edit__check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--se-ink);
  cursor: pointer;
  user-select: none;
}

.d2-sp-edit__check input[type="checkbox"] {
  accent-color: #d6a74e;
  cursor: pointer;
}

.d2-sp-edit__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 5px 10px;
  border-radius: 4px;
  border: 1px solid var(--se-line);
  background: rgba(36, 28, 19, 0.92);
  color: var(--se-ink);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s, border-color 0.12s, color 0.12s;
}

.d2-sp-edit__btn:hover:not(:disabled) {
  border-color: var(--se-line-strong);
  background: rgba(58, 43, 24, 0.95);
  color: var(--se-gold-hot);
}

.d2-sp-edit__btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.d2-sp-edit__btn--sm {
  padding: 3px 7px;
  font-size: 11px;
}

.d2-sp-edit__btn--primary {
  background: linear-gradient(180deg, rgba(128, 90, 32, 0.94), rgba(78, 52, 16, 0.96));
  border-color: var(--se-gold);
  color: var(--se-gold-hot);
  font-weight: 700;
}

.d2-sp-edit__btn--primary:hover:not(:disabled) {
  background: linear-gradient(180deg, rgba(154, 110, 42, 0.98), rgba(98, 66, 22, 0.98));
}

.d2-sp-edit__btn--active {
  background: rgba(110, 79, 32, 0.72);
  border-color: var(--se-gold);
  color: var(--se-gold-hot);
}

.d2-sp-edit__btn--danger {
  border-color: rgba(255, 128, 117, 0.45);
  color: #ffb8b2;
}

.d2-sp-edit__btn--danger:hover:not(:disabled) {
  background: rgba(110, 28, 22, 0.85);
  border-color: var(--se-red);
}

/* Skills authentic 6-row x 3-col tree grid */
.d2-sp-edit__subtabs {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.d2-sp-edit__skill-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 7px;
}

.d2-sp-edit__skill-cell {
  min-height: 62px;
  border-radius: 5px;
  border: 1px solid rgba(164, 130, 72, 0.24);
  background: rgba(20, 15, 10, 0.88);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 5px;
}

.d2-sp-edit__skill-cell--empty {
  border-style: dashed;
  border-color: rgba(164, 130, 72, 0.1);
  background: rgba(14, 11, 8, 0.35);
}

.d2-sp-edit__skill-cell--active {
  border-color: var(--se-gold);
  background: linear-gradient(180deg, rgba(56, 41, 20, 0.7), rgba(24, 18, 11, 0.92));
}

.d2-sp-edit__skill-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 4px;
}

.d2-sp-edit__skill-name {
  font-size: 12px;
  font-weight: 700;
  color: var(--se-ink);
  line-height: 1.25;
}

.d2-sp-edit__skill-cell--active .d2-sp-edit__skill-name {
  color: var(--se-gold-hot);
}

.d2-sp-edit__skill-req {
  font-size: 10px;
  color: var(--se-ink-dim);
  white-space: nowrap;
}

.d2-sp-edit__skill-ctrl {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.d2-sp-edit__skill-input {
  width: 48px;
  text-align: center;
  padding: 2px 4px;
  font-size: 12px;
}

/* Waypoints 5-Act cards */
.d2-sp-edit__wp-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.d2-sp-edit__wp-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px 6px;
  border-radius: 3px;
  background: rgba(12, 9, 6, 0.55);
  font-size: 12px;
}

.d2-sp-edit__wp-item--locked {
  opacity: 0.85;
}

/* Quests rows */
.d2-sp-edit__quest-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.d2-sp-edit__quest-row {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 4px;
  border: 1px solid rgba(164, 130, 72, 0.2);
  background: rgba(12, 9, 6, 0.65);
}

.d2-sp-edit__quest-row--done {
  border-color: rgba(105, 224, 122, 0.36);
  background: rgba(18, 42, 22, 0.32);
}

.d2-sp-edit__quest-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.d2-sp-edit__quest-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--se-ink);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.d2-sp-edit__quest-reward {
  font-size: 11px;
  color: var(--se-ink-dim);
}

.d2-sp-edit__quest-hex {
  font-family: monospace;
  font-size: 10.5px;
  color: var(--se-blue);
  background: rgba(20, 34, 58, 0.55);
  padding: 1px 5px;
  border-radius: 3px;
}

.d2-sp-edit__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 14px;
  background: rgba(17, 13, 9, 0.98);
  border-top: 1px solid var(--se-line);
  flex-shrink: 0;
  flex-wrap: wrap;
}

.d2-sp-edit__status {
  font-size: 11.5px;
  color: var(--se-green);
  display: flex;
  align-items: center;
  gap: 6px;
}

.d2-sp-edit__status--err {
  color: var(--se-red);
}

.d2-sp-edit__footer-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

@media (max-width: 840px) {
  .d2-sp-edit__dialog {
    width: calc(100vw - 12px);
    height: calc(100vh - 12px);
  }
  .d2-sp-edit__header,
  .d2-sp-edit__tabs,
  .d2-sp-edit__body,
  .d2-sp-edit__footer {
    padding-left: 10px;
    padding-right: 10px;
  }
  .d2-sp-edit__grid-2 {
    grid-template-columns: 1fr;
  }
  .d2-sp-edit__quest-row {
    grid-template-columns: 1fr;
    gap: 5px;
  }
}
`

function ensureStyles(doc: Document): void {
  if (doc.getElementById(SP_SAVE_EDITOR_STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = SP_SAVE_EDITOR_STYLE_ID
  style.textContent = EDITOR_CSS
  doc.head.appendChild(style)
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
  let dirty = false
  let saving = false
  let activeTab: EditorTabId = 'attrs'
  let activeSkillTab: 0 | 1 | 2 = 0
  let activeWaypointDiff: DifficultyIndex = 0
  let activeQuestDiff: DifficultyIndex = 0
  let autoRecalcVitals = true
  let showRawQuestHex = false
  let feedback: { readonly kind: 'ok' | 'err'; readonly text: string } | null = null

  const isEn = (): boolean => host.getLang() === 'en'
  const t = (zh: string, en: string): string => (isEn() ? en : zh)
  const pick = (m: BilingualMessage): string => (isEn() ? m.en : m.zh)

  const markDirty = (): void => {
    dirty = true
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
    ensureStyles(doc)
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

  const makeNumberField = (opts: {
    readonly fieldId: string
    readonly label: string
    readonly hint?: string | undefined
    readonly value: number
    readonly min: number
    readonly max: number
    readonly onInputVal: (val: number) => void
    readonly onCommitVal?: ((val: number) => void) | undefined
    readonly extraBtn?: {
      readonly label: string
      readonly presetId: string
      readonly onClick: () => void
    } | undefined
  }): HTMLDivElement => {
    const wrap = doc!.createElement('div')
    wrap.className = 'd2-sp-edit__field'
    const lblRow = doc!.createElement('div')
    lblRow.className = 'd2-sp-edit__field-label'
    const lblSpan = doc!.createElement('span')
    lblSpan.textContent = opts.label
    lblRow.appendChild(lblSpan)
    if (opts.hint) {
      const hintSpan = doc!.createElement('span')
      hintSpan.className = 'd2-sp-edit__field-hint'
      hintSpan.textContent = opts.hint
      lblRow.appendChild(hintSpan)
    }

    const inputRow = doc!.createElement('div')
    inputRow.className = 'd2-sp-edit__input-row'
    const inp = doc!.createElement('input')
    inp.type = 'number'
    inp.className = 'd2-sp-edit__input'
    inp.dataset['spEditField'] = opts.fieldId
    inp.min = String(opts.min)
    inp.max = String(opts.max)
    inp.step = '1'
    inp.value = String(opts.value)
    inp.addEventListener('input', () => {
      const parsed = Number(inp.value)
      if (!Number.isFinite(parsed)) return
      opts.onInputVal(Math.max(opts.min, Math.min(opts.max, Math.trunc(parsed))))
      markDirty()
    })
    inp.addEventListener('change', () => {
      const parsed = Number(inp.value)
      const clamped = Number.isFinite(parsed)
        ? Math.max(opts.min, Math.min(opts.max, Math.trunc(parsed)))
        : opts.min
      inp.value = String(clamped)
      if (opts.onCommitVal) {
        opts.onCommitVal(clamped)
      } else {
        opts.onInputVal(clamped)
      }
      dirty = true
      renderModal()
    })
    inputRow.appendChild(inp)

    if (opts.extraBtn) {
      const btn = doc!.createElement('button')
      btn.type = 'button'
      btn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
      btn.dataset['spEditPreset'] = opts.extraBtn.presetId
      btn.textContent = opts.extraBtn.label
      btn.addEventListener('click', () => {
        opts.extraBtn!.onClick()
        dirty = true
        renderModal()
      })
      inputRow.appendChild(btn)
    }

    wrap.append(lblRow, inputRow)
    return wrap
  }

  const renderAttrsTab = (container: HTMLElement, d: D2sEditorDraft): void => {
    const budgets = computeExpectedPointBudgets113c(d)
    const derivedVitals = computeDerivedVitals113c(d)
    const titleMsg = getEditorCharacterTitle(d)
    const invGoldCap = getInventoryGoldLimit(d.level)

    // Quick preset toolbar
    const bar = doc!.createElement('div')
    bar.className = 'd2-sp-edit__toolbar'
    const barLbl = doc!.createElement('span')
    barLbl.className = 'd2-sp-edit__toolbar-label'
    barLbl.textContent = t('快捷模板：', 'Quick Presets:')
    bar.appendChild(barLbl)

    const addPresetBtn = (id: string, label: string, onClick: () => void, cls = ''): void => {
      const b = doc!.createElement('button')
      b.type = 'button'
      b.className = `d2-sp-edit__btn d2-sp-edit__btn--sm${cls ? ` ${cls}` : ''}`
      b.dataset['spEditPreset'] = id
      b.textContent = label
      b.addEventListener('click', () => {
        onClick()
        dirty = true
        feedback = null
        renderModal()
      })
      bar.appendChild(b)
    }

    addPresetBtn('lv85_mf', t('Lv.85 地狱刷宝模板', 'Lv.85 Hell-Ready'), () => {
      applyCharacterQuickPreset(d, 'lv85_mf')
    })
    addPresetBtn('lv99_max', t('Lv.99 满级全通关模板', 'Lv.99 Maxed All-Clear'), () => {
      applyCharacterQuickPreset(d, 'lv99_max')
    })
    addPresetBtn('sync_budgets', t('按等级与任务核算剩余点数', 'Sync Stat/Skill Budgets'), () => {
      const b = computeExpectedPointBudgets113c(d)
      d.statPts = b.expectedRemainingStatPoints
      d.skillPts = b.expectedRemainingSkillPoints
    })
    addPresetBtn('recalc_vitals', t('重算血蓝耐力', 'Recalculate Vitals'), () => {
      applyDerivedVitalsToDraft(d)
    })
    addPresetBtn('reset_attrs', t('重置属性点 (洗点)', 'Reset Core Stats'), () => {
      resetDraftAttributes(d, true)
    })
    container.appendChild(bar)

    // Helpful 1.13c budget readout banner (non-blocking)
    const budgetBanner = doc!.createElement('div')
    budgetBanner.className = 'd2-sp-edit__banner'
    budgetBanner.textContent = t(
      `1.13c 合法点数参考（Lv.${d.level} + 已完成任务奖励 +${budgets.questStatBonus} 属性 / +${budgets.questSkillBonus} 技能 / +${derivedVitals.goldenBirdCount * 20} 生命）：属性点已用 ${budgets.spentStatPoints}/${budgets.totalStatPoints}（建议剩余 ${budgets.expectedRemainingStatPoints}），技能点已用 ${budgets.spentSkillPoints}/${budgets.totalSkillPoints}（建议剩余 ${budgets.expectedRemainingSkillPoints}）。`,
      `1.13c Budget Reference (Lv.${d.level} + Quests +${budgets.questStatBonus} stat / +${budgets.questSkillBonus} skill / +${derivedVitals.goldenBirdCount * 20} life): Stats spent ${budgets.spentStatPoints}/${budgets.totalStatPoints} (rem ${budgets.expectedRemainingStatPoints}), Skills spent ${budgets.spentSkillPoints}/${budgets.totalSkillPoints} (rem ${budgets.expectedRemainingSkillPoints}).`,
    )
    container.appendChild(budgetBanner)

    const grid = doc!.createElement('div')
    grid.className = 'd2-sp-edit__grid-2'

    // Card 1: Core Attributes & Level/Experience
    const coreCard = doc!.createElement('div')
    coreCard.className = 'd2-sp-edit__card'
    const coreHead = doc!.createElement('div')
    coreHead.className = 'd2-sp-edit__card-head'
    const coreTitle = doc!.createElement('h4')
    coreTitle.className = 'd2-sp-edit__card-title'
    coreTitle.textContent = t('等级与基础属性', 'Level & Core Attributes')
    coreHead.appendChild(coreTitle)
    coreCard.appendChild(coreHead)

    const coreFields = doc!.createElement('div')
    coreFields.className = 'd2-sp-edit__field-grid'
    const expNext =
      d.level < MAX_CHARACTER_LEVEL_113C
        ? getExpThreshold113c(d.level, CLASS_ID_TO_EXP_NAME_113C[d.classId])
        : D2S_MAX_EXPERIENCE_113C

    coreFields.append(
      makeNumberField({
        fieldId: 'level',
        label: t('角色等级 (Level)', 'Character Level'),
        hint: '1–99',
        value: d.level,
        min: 1,
        max: MAX_CHARACTER_LEVEL_113C,
        onInputVal: (v) => setDraftLevelWithExp(d, v, { recalculateVitals: autoRecalcVitals }),
        onCommitVal: (v) => setDraftLevelWithExp(d, v, { recalculateVitals: autoRecalcVitals }),
      }),
      makeNumberField({
        fieldId: 'experience',
        label: t('经验值 (Experience)', 'Experience'),
        hint: d.level < 99 ? `下级 ${expNext.toLocaleString()}` : 'MAX',
        value: d.experience,
        min: 0,
        max: D2S_MAX_EXPERIENCE_113C,
        onInputVal: (v) => {
          d.experience = v
        },
      }),
      makeNumberField({
        fieldId: 'strength',
        label: t('力量 (Strength)', 'Strength'),
        hint: `0–${D2S_MAX_CORE_STAT_113C}`,
        value: d.strength,
        min: 0,
        max: D2S_MAX_CORE_STAT_113C,
        onInputVal: (v) => {
          d.strength = v
        },
      }),
      makeNumberField({
        fieldId: 'dexterity',
        label: t('敏捷 (Dexterity)', 'Dexterity'),
        hint: `0–${D2S_MAX_CORE_STAT_113C}`,
        value: d.dexterity,
        min: 0,
        max: D2S_MAX_CORE_STAT_113C,
        onInputVal: (v) => {
          d.dexterity = v
        },
      }),
      makeNumberField({
        fieldId: 'vitality',
        label: t('体力 (Vitality)', 'Vitality'),
        hint: `0–${D2S_MAX_CORE_STAT_113C}`,
        value: d.vitality,
        min: 0,
        max: D2S_MAX_CORE_STAT_113C,
        onInputVal: (v) => {
          d.vitality = v
          if (autoRecalcVitals) applyDerivedVitalsToDraft(d)
        },
        onCommitVal: (v) => {
          d.vitality = v
          if (autoRecalcVitals) applyDerivedVitalsToDraft(d)
        },
      }),
      makeNumberField({
        fieldId: 'energy',
        label: t('精力 (Energy)', 'Energy'),
        hint: `0–${D2S_MAX_CORE_STAT_113C}`,
        value: d.energy,
        min: 0,
        max: D2S_MAX_CORE_STAT_113C,
        onInputVal: (v) => {
          d.energy = v
          if (autoRecalcVitals) applyDerivedVitalsToDraft(d)
        },
        onCommitVal: (v) => {
          d.energy = v
          if (autoRecalcVitals) applyDerivedVitalsToDraft(d)
        },
      }),
      makeNumberField({
        fieldId: 'statPts',
        label: t('剩余属性点', 'Unspent Stat Pts'),
        hint: `0–${D2S_MAX_STAT_PTS_113C}`,
        value: d.statPts,
        min: 0,
        max: D2S_MAX_STAT_PTS_113C,
        onInputVal: (v) => {
          d.statPts = v
        },
      }),
      makeNumberField({
        fieldId: 'skillPts',
        label: t('剩余技能点', 'Unspent Skill Pts'),
        hint: `0–${D2S_MAX_SKILL_PTS_113C}`,
        value: d.skillPts,
        min: 0,
        max: D2S_MAX_SKILL_PTS_113C,
        onInputVal: (v) => {
          d.skillPts = v
        },
      }),
    )
    coreCard.appendChild(coreFields)
    grid.appendChild(coreCard)

    // Card 2: Vitals & Gold
    const vitalsCard = doc!.createElement('div')
    vitalsCard.className = 'd2-sp-edit__card'
    const vitalsHead = doc!.createElement('div')
    vitalsHead.className = 'd2-sp-edit__card-head'
    const vitalsTitle = doc!.createElement('h4')
    vitalsTitle.className = 'd2-sp-edit__card-title'
    vitalsTitle.textContent = t('生命 / 法力 / 耐力与金币', 'Vitals & Gold')

    const autoChk = doc!.createElement('label')
    autoChk.className = 'd2-sp-edit__check'
    const autoInp = doc!.createElement('input')
    autoInp.type = 'checkbox'
    autoInp.checked = autoRecalcVitals
    autoInp.addEventListener('change', () => {
      autoRecalcVitals = autoInp.checked
    })
    autoChk.append(autoInp, doc!.createTextNode(t('改等级/体/精自动重算', 'Auto-sync vitals')))
    vitalsHead.append(vitalsTitle, autoChk)
    vitalsCard.appendChild(vitalsHead)

    const vitalFields = doc!.createElement('div')
    vitalFields.className = 'd2-sp-edit__field-grid'
    vitalFields.append(
      makeNumberField({
        fieldId: 'maxHp',
        label: t('基础生命上限', 'Base Max Life'),
        hint: t(`公式 ${derivedVitals.maxHp}`, `Calc ${derivedVitals.maxHp}`),
        value: d.maxHp,
        min: 1,
        max: D2S_MAX_VITAL_DISPLAY_113C,
        onInputVal: (v) => {
          d.maxHp = v
          d.maxHpFrac = 0
          if (d.hp > v) {
            d.hp = v
            d.hpFrac = 0
          }
        },
      }),
      makeNumberField({
        fieldId: 'hp',
        label: t('当前生命', 'Current Life'),
        hint: `0–${D2S_MAX_VITAL_DISPLAY_113C}`,
        value: d.hp,
        min: 0,
        max: D2S_MAX_VITAL_DISPLAY_113C,
        onInputVal: (v) => {
          d.hp = v
          d.hpFrac = 0
        },
      }),
      makeNumberField({
        fieldId: 'maxMana',
        label: t('基础法力上限', 'Base Max Mana'),
        hint: t(`公式 ${derivedVitals.maxMana}`, `Calc ${derivedVitals.maxMana}`),
        value: d.maxMana,
        min: 0,
        max: D2S_MAX_VITAL_DISPLAY_113C,
        onInputVal: (v) => {
          d.maxMana = v
          d.maxManaFrac = 0
          if (d.mana > v) {
            d.mana = v
            d.manaFrac = 0
          }
        },
      }),
      makeNumberField({
        fieldId: 'mana',
        label: t('当前法力', 'Current Mana'),
        hint: `0–${D2S_MAX_VITAL_DISPLAY_113C}`,
        value: d.mana,
        min: 0,
        max: D2S_MAX_VITAL_DISPLAY_113C,
        onInputVal: (v) => {
          d.mana = v
          d.manaFrac = 0
        },
      }),
      makeNumberField({
        fieldId: 'maxStamina',
        label: t('基础耐力上限', 'Base Max Stamina'),
        hint: t(`公式 ${derivedVitals.maxStamina}`, `Calc ${derivedVitals.maxStamina}`),
        value: d.maxStamina,
        min: 1,
        max: D2S_MAX_VITAL_DISPLAY_113C,
        onInputVal: (v) => {
          d.maxStamina = v
          d.maxStaminaFrac = 0
          if (d.stamina > v) {
            d.stamina = v
            d.staminaFrac = 0
          }
        },
      }),
      makeNumberField({
        fieldId: 'stamina',
        label: t('当前耐力', 'Current Stamina'),
        hint: `0–${D2S_MAX_VITAL_DISPLAY_113C}`,
        value: d.stamina,
        min: 0,
        max: D2S_MAX_VITAL_DISPLAY_113C,
        onInputVal: (v) => {
          d.stamina = v
          d.staminaFrac = 0
        },
      }),
      makeNumberField({
        fieldId: 'gold',
        label: t('背包金币', 'Inventory Gold'),
        hint: `≤ ${invGoldCap.toLocaleString()}`,
        value: d.gold,
        min: 0,
        max: invGoldCap,
        onInputVal: (v) => {
          d.gold = v
        },
        extraBtn: {
          label: t('满', 'Max'),
          presetId: 'max_gold',
          onClick: () => {
            d.gold = getInventoryGoldLimit(d.level)
          },
        },
      }),
      makeNumberField({
        fieldId: 'goldBank',
        label: t('储物箱金币', 'Stash Gold'),
        hint: `≤ ${STASH_GOLD_CAP.toLocaleString()}`,
        value: d.goldBank,
        min: 0,
        max: STASH_GOLD_CAP,
        onInputVal: (v) => {
          d.goldBank = v
        },
        extraBtn: {
          label: t('满', 'Max'),
          presetId: 'max_bank',
          onClick: () => {
            d.goldBank = STASH_GOLD_CAP
          },
        },
      }),
    )
    vitalsCard.appendChild(vitalFields)
    grid.appendChild(vitalsCard)
    container.appendChild(grid)

    // Card 3: Difficulty Progression, Starting Act & Mode Flags
    const progCard = doc!.createElement('div')
    progCard.className = 'd2-sp-edit__card'
    const progHead = doc!.createElement('div')
    progHead.className = 'd2-sp-edit__card-head'
    const progTitle = doc!.createElement('h4')
    progTitle.className = 'd2-sp-edit__card-title'
    progTitle.textContent = t(
      `难度权限、出生幕与角色模式（当前称号：${pick(titleMsg)}）`,
      `Difficulty Access, Starting Acts & Character Mode (Title: ${pick(titleMsg)})`,
    )
    progHead.appendChild(progTitle)
    progCard.appendChild(progHead)

    const progRow = doc!.createElement('div')
    progRow.className = 'd2-sp-edit__grid-2'

    // Progression selector
    const progField = doc!.createElement('div')
    progField.className = 'd2-sp-edit__field'
    const progLbl = doc!.createElement('div')
    progLbl.className = 'd2-sp-edit__field-label'
    progLbl.textContent = t('通关进度 / 解锁难度 (0x25)', 'Difficulty Progression (0x25)')
    const progSel = doc!.createElement('select')
    progSel.className = 'd2-sp-edit__select'
    progSel.dataset['spEditField'] = 'progression'
    const step = d.isExpansion ? 5 : 4
    const progOpts: readonly { readonly val: number; readonly label: string }[] = [
      { val: 0, label: t('仅普通难度 (progression=0)', 'Normal Only (progression=0)') },
      {
        val: step,
        label: t(
          `已通普通 · 解锁噩梦 (progression=${step})`,
          `Normal Cleared · Nightmare Unlocked (${step})`,
        ),
      },
      {
        val: step * 2,
        label: t(
          `已通噩梦 · 解锁地狱 (progression=${step * 2})`,
          `Nightmare Cleared · Hell Unlocked (${step * 2})`,
        ),
      },
      {
        val: step * 3,
        label: t(
          `已通地狱 · 最高称号 (progression=${step * 3})`,
          `Hell Cleared · Max Title (${step * 3})`,
        ),
      },
    ]
    const matchedExact = progOpts.some((o) => o.val === d.progression)
    for (const o of progOpts) {
      const opt = doc!.createElement('option')
      opt.value = String(o.val)
      opt.textContent = o.label
      opt.selected = d.progression === o.val
      progSel.appendChild(opt)
    }
    if (!matchedExact) {
      const customOpt = doc!.createElement('option')
      customOpt.value = String(d.progression)
      customOpt.textContent = t(`当前自定义进度 (${d.progression})`, `Custom Progression (${d.progression})`)
      customOpt.selected = true
      progSel.appendChild(customOpt)
    }
    progSel.addEventListener('change', () => {
      d.progression = Number(progSel.value) || 0
      dirty = true
      renderModal()
    })
    progField.append(progLbl, progSel)

    // Default active difficulty selector
    const diffField = doc!.createElement('div')
    diffField.className = 'd2-sp-edit__field'
    const diffLbl = doc!.createElement('div')
    diffLbl.className = 'd2-sp-edit__field-label'
    diffLbl.textContent = t('默认激活难度 (0xA8 0x80 位)', 'Default Active Difficulty')
    const diffSel = doc!.createElement('select')
    diffSel.className = 'd2-sp-edit__select'
    diffSel.dataset['spEditField'] = 'activeDifficulty'
    for (const diffIdx of [0, 1, 2] as const) {
      const opt = doc!.createElement('option')
      opt.value = String(diffIdx)
      opt.textContent = pick(DIFFICULTY_LABELS_113C[diffIdx])
      opt.selected = d.activeDifficulty === diffIdx
      diffSel.appendChild(opt)
    }
    diffSel.addEventListener('change', () => {
      d.activeDifficulty = Number(diffSel.value) as DifficultyIndex
      dirty = true
      renderModal()
    })
    diffField.append(diffLbl, diffSel)
    progRow.append(progField, diffField)
    progCard.appendChild(progRow)

    // Per-difficulty starting Act selectors
    const actGrid = doc!.createElement('div')
    actGrid.className = 'd2-sp-edit__grid-3'
    const maxActIdx: ActIndex = d.isExpansion ? 4 : 3
    for (const diffIdx of [0, 1, 2] as const) {
      const f = doc!.createElement('div')
      f.className = 'd2-sp-edit__field'
      const l = doc!.createElement('div')
      l.className = 'd2-sp-edit__field-label'
      l.textContent = t(
        `${pick(DIFFICULTY_LABELS_113C[diffIdx])}所在幕`,
        `${pick(DIFFICULTY_LABELS_113C[diffIdx])} Starting Act`,
      )
      const sel = doc!.createElement('select')
      sel.className = 'd2-sp-edit__select'
      sel.dataset['spEditField'] = `act-${diffIdx}`
      for (let a = 0; a <= maxActIdx; a++) {
        const opt = doc!.createElement('option')
        opt.value = String(a)
        opt.textContent = pick(ACT_LABELS_113C[a]!)
        opt.selected = d.difficultyActs[diffIdx] === a
        sel.appendChild(opt)
      }
      sel.addEventListener('change', () => {
        d.difficultyActs[diffIdx] = Number(sel.value) as ActIndex
        dirty = true
        renderModal()
      })
      f.append(l, sel)
      actGrid.appendChild(f)
    }
    progCard.appendChild(actGrid)

    // Mode checkboxes: Expansion, Hardcore, Dead/Revive
    const flagsRow = doc!.createElement('div')
    flagsRow.className = 'd2-sp-edit__check-row'

    const addFlagCheck = (
      fieldId: string,
      label: string,
      checked: boolean,
      onChange: (val: boolean) => void,
    ): void => {
      const lbl = doc!.createElement('label')
      lbl.className = 'd2-sp-edit__check'
      const cb = doc!.createElement('input')
      cb.type = 'checkbox'
      cb.dataset['spEditField'] = fieldId
      cb.checked = checked
      cb.addEventListener('change', () => {
        onChange(cb.checked)
        dirty = true
        renderModal()
      })
      lbl.append(cb, doc!.createTextNode(label))
      flagsRow.appendChild(lbl)
    }

    addFlagCheck('isExpansion', t('资料片人物 (LoD)', 'Expansion (LoD)'), d.isExpansion, (v) => {
      d.isExpansion = v
      if (!v) {
        for (const di of [0, 1, 2] as const) {
          if (d.difficultyActs[di] > 3) d.difficultyActs[di] = 3
        }
        if (d.progression > 12) d.progression = 12
      }
    })
    addFlagCheck('isHardcore', t('专家模式 (Hardcore)', 'Hardcore'), d.isHardcore, (v) => {
      d.isHardcore = v
      if (!v) d.isDead = false
    })
    addFlagCheck('isDead', t('已阵亡标记 (取消勾选可复活专家角色)', 'Dead Flag (uncheck to Revive HC)'), d.isDead, (v) => {
      d.isDead = v
    })

    progCard.appendChild(flagsRow)
    container.appendChild(progCard)
  }

  const renderSkillsTab = (container: HTMLElement, d: D2sEditorDraft): void => {
    const skillTabs = getEditorClassSkillTabs(d.classCode)
    const cap = getDraftSkillCap(d)
    const budgets = computeExpectedPointBudgets113c(d)

    // Toolbar
    const bar = doc!.createElement('div')
    bar.className = 'd2-sp-edit__toolbar'

    const addAction = (id: string, label: string, onClick: () => void, cls = ''): void => {
      const btn = doc!.createElement('button')
      btn.type = 'button'
      btn.className = `d2-sp-edit__btn d2-sp-edit__btn--sm${cls ? ` ${cls}` : ''}`
      btn.dataset['spEditSkillAction'] = id
      btn.textContent = label
      btn.addEventListener('click', () => {
        onClick()
        dirty = true
        renderModal()
      })
      bar.appendChild(btn)
    }

    addAction('reset', t('一键洗点 (清零并返还)', 'Reset All & Refund'), () => {
      resetDraftSkills(d, true)
    })
    addAction('prereqs', t('自动补齐前置技能 (1级)', 'Auto-Fill Prereqs (Lv.1)'), () => {
      autoFillSkillPrerequisites(d)
    })
    addAction('max_tab', t(`本系全满 ${cap} 级`, `Max Current Tab (${cap})`), () => {
      setSkillTabLevel(d, activeSkillTab, cap)
    })
    addAction('max_all', t(`全技能满 ${cap} 级`, `Max All 30 Skills (${cap})`), () => {
      setAllSkillsLevel(d, cap)
    })

    // Unlock cap toggle (20 vs 99)
    const capLbl = doc!.createElement('label')
    capLbl.className = 'd2-sp-edit__check'
    capLbl.style.marginLeft = 'auto'
    const capCb = doc!.createElement('input')
    capCb.type = 'checkbox'
    capCb.dataset['spEditSkillUnlockCap'] = 'true'
    capCb.checked = d.allowUnlockedSkillCap
    capCb.addEventListener('change', () => {
      d.allowUnlockedSkillCap = capCb.checked
      if (!d.allowUnlockedSkillCap) {
        for (let i = 0; i < 30; i++) {
          if (d.skillLevels[i]! > D2S_STANDARD_SKILL_CAP_113C) {
            d.skillLevels[i] = D2S_STANDARD_SKILL_CAP_113C
          }
        }
      }
      dirty = true
      renderModal()
    })
    capLbl.append(
      capCb,
      doc!.createTextNode(
        t(`突破 20 级上限 (最高 ${D2S_UNLOCKED_SKILL_CAP})`, `Unlock Cap (max ${D2S_UNLOCKED_SKILL_CAP})`),
      ),
    )
    bar.appendChild(capLbl)
    container.appendChild(bar)

    // Sub-tabs for the 3 class skill trees + live spent readout
    const subRow = doc!.createElement('div')
    subRow.className = 'd2-sp-edit__banner'
    const subTabs = doc!.createElement('div')
    subTabs.className = 'd2-sp-edit__subtabs'

    for (const st of skillTabs) {
      let tabSum = 0
      for (const slot of st.skills) {
        tabSum += d.skillLevels[slot.slotIndex] ?? 0
      }
      const btn = doc!.createElement('button')
      btn.type = 'button'
      btn.className = `d2-sp-edit__btn d2-sp-edit__btn--sm${activeSkillTab === st.tabIndex ? ' d2-sp-edit__btn--active' : ''}`
      btn.dataset['spEditSkillTab'] = String(st.tabIndex)
      btn.textContent = `${t(st.labelZh, st.labelEn)} (${tabSum})`
      btn.addEventListener('click', () => {
        activeSkillTab = st.tabIndex
        renderModal()
      })
      subTabs.appendChild(btn)
    }

    const summary = doc!.createElement('span')
    summary.style.fontSize = '11.5px'
    summary.style.color = '#d9c496'
    summary.textContent = t(
      `已投技能点：${budgets.spentSkillPoints} · 未分配技能点：${d.skillPts}`,
      `Spent: ${budgets.spentSkillPoints} · Unspent: ${d.skillPts}`,
    )
    subRow.append(subTabs, summary)
    container.appendChild(subRow)

    // Authentic 6-row x 3-col skill tree grid for activeSkillTab
    const activeGroup = skillTabs[activeSkillTab]!
    const byPos = new Map<string, (typeof activeGroup.skills)[number]>()
    for (const s of activeGroup.skills) {
      byPos.set(`${s.row}:${s.col}`, s)
    }

    const grid = doc!.createElement('div')
    grid.className = 'd2-sp-edit__skill-grid'

    for (let row = 1; row <= 6; row++) {
      for (let col = 1; col <= 3; col++) {
        const slot = byPos.get(`${row}:${col}`)
        const cell = doc!.createElement('div')
        if (!slot) {
          cell.className = 'd2-sp-edit__skill-cell d2-sp-edit__skill-cell--empty'
          grid.appendChild(cell)
          continue
        }

        const curLv = d.skillLevels[slot.slotIndex] ?? 0
        cell.className = `d2-sp-edit__skill-cell${curLv > 0 ? ' d2-sp-edit__skill-cell--active' : ''}`

        const top = doc!.createElement('div')
        top.className = 'd2-sp-edit__skill-top'
        const nameEl = doc!.createElement('div')
        nameEl.className = 'd2-sp-edit__skill-name'
        nameEl.textContent = t(slot.nameZh, slot.nameEn)
        const reqEl = doc!.createElement('span')
        reqEl.className = 'd2-sp-edit__skill-req'
        reqEl.textContent = `Lv.${slot.reqlevel}`
        top.append(nameEl, reqEl)

        const ctrl = doc!.createElement('div')
        ctrl.className = 'd2-sp-edit__skill-ctrl'

        const minusBtn = doc!.createElement('button')
        minusBtn.type = 'button'
        minusBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
        minusBtn.textContent = '−'
        minusBtn.disabled = curLv <= 0
        minusBtn.addEventListener('click', () => {
          d.skillLevels[slot.slotIndex] = Math.max(0, (d.skillLevels[slot.slotIndex] ?? 0) - 1)
          dirty = true
          renderModal()
        })

        const inp = doc!.createElement('input')
        inp.type = 'number'
        inp.className = 'd2-sp-edit__input d2-sp-edit__skill-input'
        inp.dataset['spEditSkillSlot'] = String(slot.slotIndex)
        inp.min = '0'
        inp.max = String(cap)
        inp.value = String(curLv)
        inp.addEventListener('input', () => {
          const parsed = Number(inp.value)
          if (!Number.isFinite(parsed)) return
          d.skillLevels[slot.slotIndex] = Math.max(0, Math.min(cap, Math.trunc(parsed)))
          markDirty()
        })
        inp.addEventListener('change', () => {
          const parsed = Number(inp.value)
          const clamped = Number.isFinite(parsed)
            ? Math.max(0, Math.min(cap, Math.trunc(parsed)))
            : 0
          d.skillLevels[slot.slotIndex] = clamped
          dirty = true
          renderModal()
        })

        const plusBtn = doc!.createElement('button')
        plusBtn.type = 'button'
        plusBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
        plusBtn.textContent = '+'
        plusBtn.disabled = curLv >= cap
        plusBtn.addEventListener('click', () => {
          d.skillLevels[slot.slotIndex] = Math.min(cap, (d.skillLevels[slot.slotIndex] ?? 0) + 1)
          dirty = true
          renderModal()
        })

        const maxBtn = doc!.createElement('button')
        maxBtn.type = 'button'
        maxBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
        maxBtn.textContent = String(cap)
        maxBtn.addEventListener('click', () => {
          d.skillLevels[slot.slotIndex] = curLv === cap ? 0 : cap
          dirty = true
          renderModal()
        })

        ctrl.append(minusBtn, inp, plusBtn, maxBtn)
        cell.append(top, ctrl)
        grid.appendChild(cell)
      }
    }
    container.appendChild(grid)
  }

  const renderWaypointsTab = (container: HTMLElement, d: D2sEditorDraft): void => {
    // Difficulty tabs
    const diffBar = doc!.createElement('div')
    diffBar.className = 'd2-sp-edit__banner'
    const diffTabs = doc!.createElement('div')
    diffTabs.className = 'd2-sp-edit__subtabs'
    for (const di of [0, 1, 2] as const) {
      const cnt = countUnlockedWaypoints(d, di)
      const btn = doc!.createElement('button')
      btn.type = 'button'
      btn.className = `d2-sp-edit__btn d2-sp-edit__btn--sm${activeWaypointDiff === di ? ' d2-sp-edit__btn--active' : ''}`
      btn.dataset['spEditWpDiff'] = String(di)
      btn.textContent = `${pick(DIFFICULTY_LABELS_113C[di])} (${cnt}/39)`
      btn.addEventListener('click', () => {
        activeWaypointDiff = di
        renderModal()
      })
      diffTabs.appendChild(btn)
    }
    const wpNote = doc!.createElement('span')
    wpNote.style.fontSize = '11.5px'
    wpNote.style.color = '#a99b82'
    wpNote.textContent = t(
      '注：按 1.13c 原版规则，罗格营地 (#0) 始终点亮',
      'Note: Rogue Encampment (#0) is always unlocked per 1.13c',
    )
    diffBar.append(diffTabs, wpNote)
    container.appendChild(diffBar)

    // Scope preset toolbar
    const scopeBar = doc!.createElement('div')
    scopeBar.className = 'd2-sp-edit__toolbar'
    const scopeLbl = doc!.createElement('span')
    scopeLbl.className = 'd2-sp-edit__toolbar-label'
    scopeLbl.textContent = t('点亮范围预设：', 'Unlock Scope:')
    scopeBar.appendChild(scopeLbl)

    const presets: ReadonlyArray<{ readonly id: WaypointScopePreset; readonly label: string }> = [
      { id: 'reset', label: t('仅罗格营地', 'Reset (A1 Town)') },
      { id: 'towns', label: t('仅五幕城镇 (5)', 'Towns Only (5)') },
      { id: 'act1', label: t('至第 1 幕 (9)', 'Up to Act 1 (9)') },
      { id: 'act2', label: t('至第 2 幕 (18)', 'Up to Act 2 (18)') },
      { id: 'act3', label: t('至第 3 幕 (27)', 'Up to Act 3 (27)') },
      { id: 'act4', label: t('至第 4 幕 (30)', 'Up to Act 4 (30)') },
      { id: 'all_diff', label: t('本难度全开 (39)', 'All in Difficulty (39)') },
      { id: 'all_3_diffs', label: t('三难度全开 (117)', 'All 3 Difficulties (117)') },
    ]
    for (const p of presets) {
      const btn = doc!.createElement('button')
      btn.type = 'button'
      btn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
      btn.dataset['spEditWpPreset'] = p.id
      btn.textContent = p.label
      btn.addEventListener('click', () => {
        applyWaypointScopePreset(d, activeWaypointDiff, p.id)
        dirty = true
        renderModal()
      })
      scopeBar.appendChild(btn)
    }
    container.appendChild(scopeBar)

    // 5-Act cards
    const actGrid = doc!.createElement('div')
    actGrid.className = 'd2-sp-edit__grid-2'
    const wpFlags = d.waypoints[activeWaypointDiff]

    for (const act of [1, 2, 3, 4, 5] as const) {
      const wps = EDITOR_WAYPOINTS_BY_ACT_113C[act]
      const actUnlockedCount = wps.filter((w) => wpFlags[w.waypointId]).length

      const card = doc!.createElement('div')
      card.className = 'd2-sp-edit__card'
      const head = doc!.createElement('div')
      head.className = 'd2-sp-edit__card-head'
      const hTitle = doc!.createElement('h4')
      hTitle.className = 'd2-sp-edit__card-title'
      hTitle.textContent = `${pick(ACT_LABELS_113C[act - 1]!)} (${actUnlockedCount}/${wps.length})`

      const actBtns = doc!.createElement('div')
      actBtns.className = 'd2-sp-edit__subtabs'
      const allBtn = doc!.createElement('button')
      allBtn.type = 'button'
      allBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
      allBtn.dataset['spEditWpActToggle'] = `${act}:on`
      allBtn.textContent = t('全选', 'All')
      allBtn.addEventListener('click', () => {
        setActWaypoints(d, activeWaypointDiff, act, true)
        dirty = true
        renderModal()
      })
      const noneBtn = doc!.createElement('button')
      noneBtn.type = 'button'
      noneBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
      noneBtn.dataset['spEditWpActToggle'] = `${act}:off`
      noneBtn.textContent = t('清空', 'None')
      noneBtn.addEventListener('click', () => {
        setActWaypoints(d, activeWaypointDiff, act, false)
        dirty = true
        renderModal()
      })
      actBtns.append(allBtn, noneBtn)
      head.append(hTitle, actBtns)
      card.appendChild(head)

      const list = doc!.createElement('div')
      list.className = 'd2-sp-edit__wp-list'
      for (const wp of wps) {
        const isTownZero = wp.waypointId === 0
        const item = doc!.createElement('label')
        item.className = `d2-sp-edit__wp-item${isTownZero ? ' d2-sp-edit__wp-item--locked' : ''}`
        const left = doc!.createElement('span')
        left.className = 'd2-sp-edit__check'
        const cb = doc!.createElement('input')
        cb.type = 'checkbox'
        cb.dataset['spEditWpIdx'] = String(wp.waypointId)
        cb.checked = isTownZero ? true : Boolean(wpFlags[wp.waypointId])
        cb.disabled = isTownZero
        cb.addEventListener('change', () => {
          wpFlags[wp.waypointId] = cb.checked
          dirty = true
          renderModal()
        })
        left.append(cb, doc!.createTextNode(t(wp.nameZh, wp.nameEn)))

        const areaTag = doc!.createElement('span')
        areaTag.className = 'd2-sp-edit__field-hint'
        areaTag.textContent = `#${wp.waypointId} · Area ${wp.levelId}`
        item.append(left, areaTag)
        list.appendChild(item)
      }
      card.appendChild(list)
      actGrid.appendChild(card)
    }

    container.appendChild(actGrid)
  }

  const renderQuestsTab = (container: HTMLElement, d: D2sEditorDraft): void => {
    // Difficulty tabs
    const diffBar = doc!.createElement('div')
    diffBar.className = 'd2-sp-edit__banner'
    const diffTabs = doc!.createElement('div')
    diffTabs.className = 'd2-sp-edit__subtabs'
    for (const di of [0, 1, 2] as const) {
      const done = countCompletedQuests(d, di)
      const btn = doc!.createElement('button')
      btn.type = 'button'
      btn.className = `d2-sp-edit__btn d2-sp-edit__btn--sm${activeQuestDiff === di ? ' d2-sp-edit__btn--active' : ''}`
      btn.dataset['spEditQuestDiff'] = String(di)
      btn.textContent = `${pick(DIFFICULTY_LABELS_113C[di])} (${done}/27)`
      btn.addEventListener('click', () => {
        activeQuestDiff = di
        renderModal()
      })
      diffTabs.appendChild(btn)
    }

    const rawToggle = doc!.createElement('label')
    rawToggle.className = 'd2-sp-edit__check'
    const rawCb = doc!.createElement('input')
    rawCb.type = 'checkbox'
    rawCb.dataset['spEditQuestRawToggle'] = 'true'
    rawCb.checked = showRawQuestHex
    rawCb.addEventListener('change', () => {
      showRawQuestHex = rawCb.checked
      renderModal()
    })
    rawToggle.append(rawCb, doc!.createTextNode(t('显示 16 进制任务字', 'Show Raw Hex')))
    diffBar.append(diffTabs, rawToggle)
    container.appendChild(diffBar)

    // Macro story progress presets
    const presetBar = doc!.createElement('div')
    presetBar.className = 'd2-sp-edit__toolbar'
    const presetLbl = doc!.createElement('span')
    presetLbl.className = 'd2-sp-edit__toolbar-label'
    presetLbl.textContent = t('剧情阶段预设：', 'Story Stage Presets:')
    presetBar.appendChild(presetLbl)

    const storyPresets: ReadonlyArray<{ readonly id: StoryProgressPreset; readonly label: string }> = [
      { id: 'fresh', label: t('重置本难度', 'Reset Difficulty') },
      { id: 'start_act_2', label: t('推至第 2 幕', 'Reach Act 2') },
      { id: 'start_act_3', label: t('推至第 3 幕', 'Reach Act 3') },
      { id: 'start_act_4', label: t('推至第 4 幕', 'Reach Act 4') },
      { id: 'start_act_5', label: t('推至第 5 幕', 'Reach Act 5') },
      { id: 'clear_diff', label: t('本难度全完成 (27)', 'Complete Difficulty (27)') },
      { id: 'clear_all_hell', label: t('三难度全通关 (地狱毕业)', 'Clear All 3 Difficulties') },
    ]
    for (const p of storyPresets) {
      const btn = doc!.createElement('button')
      btn.type = 'button'
      btn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
      btn.dataset['spEditQuestPreset'] = p.id
      btn.textContent = p.label
      btn.addEventListener('click', () => {
        applyStoryProgressPreset(d, activeQuestDiff, p.id)
        dirty = true
        renderModal()
      })
      presetBar.appendChild(btn)
    }
    container.appendChild(presetBar)

    // Special hidden flags: Akara Respec (Word 41) & Cow King (Word 4 bit 10)
    const specialBar = doc!.createElement('div')
    specialBar.className = 'd2-sp-edit__toolbar'
    const respecLbl = doc!.createElement('span')
    respecLbl.className = 'd2-sp-edit__toolbar-label'
    respecLbl.textContent = t('阿卡拉洗点 (Word 41)：', 'Akara Respec (Word 41):')
    const respecSel = doc!.createElement('select')
    respecSel.className = 'd2-sp-edit__select'
    respecSel.style.width = 'auto'
    respecSel.dataset['spEditRespec'] = 'true'
    const curRespec = getAkaraRespecState(d, activeQuestDiff)
    const respecOpts: ReadonlyArray<{ readonly val: AkaraRespecState; readonly label: string }> = [
      { val: 'locked', label: t('未解锁 (0x0000)', 'Locked (0x0000)') },
      { val: 'available', label: t('可使用洗点 (0x8002)', 'Available (0x8002)') },
      { val: 'used', label: t('已消耗 (0x0001)', 'Used (0x0001)') },
    ]
    for (const ro of respecOpts) {
      const opt = doc!.createElement('option')
      opt.value = ro.val
      opt.textContent = ro.label
      opt.selected = curRespec === ro.val
      respecSel.appendChild(opt)
    }
    respecSel.addEventListener('change', () => {
      setAkaraRespecState(d, activeQuestDiff, respecSel.value as AkaraRespecState)
      dirty = true
      renderModal()
    })

    const cowLbl = doc!.createElement('label')
    cowLbl.className = 'd2-sp-edit__check'
    cowLbl.style.marginLeft = '12px'
    const cowCb = doc!.createElement('input')
    cowCb.type = 'checkbox'
    cowCb.dataset['spEditCowking'] = 'true'
    cowCb.checked = getCowKingKilled(d, activeQuestDiff)
    cowCb.addEventListener('change', () => {
      setCowKingKilled(d, activeQuestDiff, cowCb.checked)
      dirty = true
      renderModal()
    })
    cowLbl.append(
      cowCb,
      doc!.createTextNode(
        t('已击杀奶牛王 (取消勾选可重新开牛关)', 'Cow King Killed (uncheck to reopen Cow Level)'),
      ),
    )
    specialBar.append(respecLbl, respecSel, cowLbl)
    container.appendChild(specialBar)

    // 5-Act Quest cards
    const qWords = d.quests[activeQuestDiff]
    for (const act of [1, 2, 3, 4, 5] as const) {
      const actQuests = QUEST_EDITOR_BY_ACT_113C[act]
      const actDone = actQuests.filter((q) => ((qWords[q.wordIndex] ?? 0) & 0x0001) !== 0).length

      const card = doc!.createElement('div')
      card.className = 'd2-sp-edit__card'
      const head = doc!.createElement('div')
      head.className = 'd2-sp-edit__card-head'
      const hTitle = doc!.createElement('h4')
      hTitle.className = 'd2-sp-edit__card-title'
      hTitle.textContent = `${pick(ACT_LABELS_113C[act - 1]!)} (${actDone}/${actQuests.length})`

      const actActions = doc!.createElement('div')
      actActions.className = 'd2-sp-edit__subtabs'
      const actCompleteBtn = doc!.createElement('button')
      actCompleteBtn.type = 'button'
      actCompleteBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
      actCompleteBtn.textContent = t('本幕全完成', 'Complete Act')
      actCompleteBtn.addEventListener('click', () => {
        for (const q of actQuests) {
          applyQuestStage(d, activeQuestDiff, q.questId, 'completed')
        }
        dirty = true
        renderModal()
      })
      const actResetBtn = doc!.createElement('button')
      actResetBtn.type = 'button'
      actResetBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
      actResetBtn.textContent = t('本幕重置', 'Reset Act')
      actResetBtn.addEventListener('click', () => {
        for (const q of actQuests) {
          applyQuestStage(d, activeQuestDiff, q.questId, 'not_started')
        }
        dirty = true
        renderModal()
      })
      actActions.append(actCompleteBtn, actResetBtn)
      head.append(hTitle, actActions)
      card.appendChild(head)

      const list = doc!.createElement('div')
      list.className = 'd2-sp-edit__quest-list'
      for (const q of actQuests) {
        const rawWord = qWords[q.wordIndex] ?? 0
        const currentStageId = resolveQuestStageId113c(rawWord, q)
        const isDone = (rawWord & 0x0001) !== 0

        const row = doc!.createElement('div')
        row.className = `d2-sp-edit__quest-row${isDone ? ' d2-sp-edit__quest-row--done' : ''}`

        const info = doc!.createElement('div')
        info.className = 'd2-sp-edit__quest-info'
        const titleLine = doc!.createElement('div')
        titleLine.className = 'd2-sp-edit__quest-title'
        titleLine.textContent = `A${q.act}Q${q.slotIndex + 1} · ${t(q.titleZh, q.titleEn)}`
        if (showRawQuestHex) {
          const hexBadge = doc!.createElement('span')
          hexBadge.className = 'd2-sp-edit__quest-hex'
          hexBadge.textContent = `W${q.wordIndex}=0x${rawWord.toString(16).toUpperCase().padStart(4, '0')}`
          titleLine.appendChild(hexBadge)
        }
        const rewardLine = doc!.createElement('div')
        rewardLine.className = 'd2-sp-edit__quest-reward'
        rewardLine.textContent = t(q.rewardSummaryZh, q.rewardSummaryEn)
        info.append(titleLine, rewardLine)

        const sel = doc!.createElement('select')
        sel.className = 'd2-sp-edit__select'
        sel.dataset['spEditQuestSelect'] = q.questId
        for (const st of q.stages) {
          const opt = doc!.createElement('option')
          opt.value = st.id
          opt.textContent = t(st.labelZh, st.labelEn)
          opt.selected = st.id === currentStageId
          sel.appendChild(opt)
        }
        sel.addEventListener('change', () => {
          applyQuestStage(d, activeQuestDiff, q.questId, sel.value)
          dirty = true
          renderModal()
        })

        row.append(info, sel)
        list.appendChild(row)
      }
      card.appendChild(list)
      container.appendChild(card)
    }
  }

  const handleSave = async (alsoDownload: boolean): Promise<void> => {
    if (!draft || !activeCharName || saving) return
    const compiled = compileCurrentDraft()
    if (!compiled || !compiled.ok) {
      feedback = {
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
        feedback = {
          kind: 'err',
          text: res.error ?? t('保存修改失败', 'Failed to save changes'),
        }
        return
      }
      originalBytes = new Uint8Array(compiled.bytes)
      draft = loadD2sEditorDraft(originalBytes)
      dirty = false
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
      feedback = { kind: 'ok', text: pick(msg) }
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
      loading.textContent = feedback?.text ?? t('正在读取角色存档...', 'Loading character save...')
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

    if (dirty) {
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

    if (feedback) {
      const fb = doc.createElement('div')
      fb.className = `d2-sp-edit__banner ${feedback.kind === 'ok' ? 'd2-sp-edit__banner--ok' : 'd2-sp-edit__banner--err'}`
      fb.textContent = feedback.text
      body.appendChild(fb)
    }

    if (activeTab === 'attrs') {
      renderAttrsTab(body, d)
    } else if (activeTab === 'skills') {
      renderSkillsTab(body, d)
    } else if (activeTab === 'waypoints') {
      renderWaypointsTab(body, d)
    } else {
      renderQuestsTab(body, d)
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
    resetBtn.disabled = !dirty || saving || !originalBytes
    resetBtn.textContent = t('还原修改', 'Revert')
    resetBtn.addEventListener('click', () => {
      if (!originalBytes) return
      draft = loadD2sEditorDraft(originalBytes)
      dirty = false
      feedback = null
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
    dirty = false
    saving = false
    feedback = null
    activeTab = 'attrs'
    activeSkillTab = 0
    isOpenState = true
    openModalDomOverlay(overlayEl)
    renderModal()

    try {
      const bytes = await host.loadSaveBytes(trimmed)
      if (!isOpenState || destroyed) return
      if (!bytes || bytes.byteLength === 0) {
        feedback = {
          kind: 'err',
          text: t(`未找到角色「${trimmed}」的本地存档`, `Save not found for "${trimmed}"`),
        }
        renderModal()
        return
      }
      originalBytes = new Uint8Array(bytes)
      draft = loadD2sEditorDraft(originalBytes)
      activeWaypointDiff = draft.activeDifficulty
      activeQuestDiff = draft.activeDifficulty
      renderModal()
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      feedback = {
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
