import { SP_SAVE_EDITOR_OVERLAY_ID, SP_SAVE_EDITOR_STYLE_ID } from './save-editor-types.ts'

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

export function ensureSaveEditorStyles(doc: Document): void {
  if (doc.getElementById(SP_SAVE_EDITOR_STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = SP_SAVE_EDITOR_STYLE_ID
  style.textContent = EDITOR_CSS
  doc.head.appendChild(style)
}
