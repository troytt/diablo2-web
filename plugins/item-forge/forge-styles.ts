/**
 * Self-contained dark gothic Diablo II stylesheet for the Single-Player Item Forge plugin
 * (`plugins/item-forge/forge-styles.ts`).
 *
 * Follows isolated scroll-container layout (`height: min(...)` with internal `overflow-y: auto`
 * columns) and responsive rules so both 800x600 and widescreen (1068x600 / 1280x720) viewports
 * stay crisp and unclipped.
 */

const STYLE_ELEMENT_ID = 'd2-item-forge-styles'

const FORGE_CSS = /* css */ `
/* Floating Single-Player HUD Entry Button */
.d2-forge-fab {
  position: fixed;
  right: 14px;
  bottom: 122px;
  z-index: 950;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border: 1px solid rgba(200, 161, 90, 0.72);
  border-radius: 3px;
  background: linear-gradient(180deg, rgba(40, 29, 17, 0.94) 0%, rgba(16, 11, 7, 0.96) 100%);
  color: #f0d797;
  font-family: var(--font-heading, "D2Exocet", Georgia, serif);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  cursor: pointer;
  box-shadow:
    0 0 0 1px rgba(0, 0, 0, 0.9),
    0 4px 14px rgba(0, 0, 0, 0.75),
    inset 0 1px 0 rgba(255, 232, 168, 0.25);
  transition: transform 120ms ease, border-color 120ms ease, color 120ms ease, box-shadow 120ms ease;
  user-select: none;
}

.d2-forge-fab:hover {
  border-color: #ffd982;
  color: #fff3cc;
  transform: translateY(-1px);
  box-shadow:
    0 0 0 1px rgba(0, 0, 0, 0.95),
    0 6px 18px rgba(0, 0, 0, 0.85),
    0 0 12px rgba(212, 164, 78, 0.35),
    inset 0 1px 0 rgba(255, 240, 194, 0.35);
}

.d2-forge-fab:active {
  transform: translateY(0);
}

.d2-forge-fab[hidden] {
  display: none !important;
}

.d2-forge-fab__icon {
  display: inline-flex;
  width: 14px;
  height: 14px;
  align-items: center;
  justify-content: center;
}

/* Modal Backdrop & Shell */
.d2-forge-overlay {
  --fg-gold: #e2c77e;
  --fg-gold-hot: #fff0c2;
  --fg-gold-dim: #8f7240;
  --fg-line: rgba(160, 128, 70, 0.24);
  --fg-line-strong: rgba(200, 161, 90, 0.48);
  --fg-ink: #e0cfa8;
  --fg-ink-dim: #9e8d6a;
  --fg-ink-faint: #6f624d;
  --fg-bg-card: rgba(20, 15, 10, 0.86);
  --fg-bg-input: rgba(8, 6, 4, 0.94);
  --fg-ok: #67d68d;
  --fg-warn: #f2c066;
  --fg-err: #ff7a6e;
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  box-sizing: border-box;
  font-family: var(--font-body, "D2Formal436", Georgia, serif);
  color: var(--fg-ink);
}

.d2-forge-overlay:not([hidden]) {
  background: radial-gradient(ellipse at 50% 40%, rgba(16, 10, 5, 0.65) 0%, rgba(2, 1, 1, 0.92) 78%);
  -webkit-backdrop-filter: blur(3px) saturate(0.65);
  backdrop-filter: blur(3px) saturate(0.65);
}

.d2-forge-overlay[hidden] {
  display: none !important;
  visibility: hidden !important;
  pointer-events: none !important;
  opacity: 0 !important;
  background: none !important;
  -webkit-backdrop-filter: none !important;
  backdrop-filter: none !important;
}

.d2-forge-overlay *,
.d2-forge-overlay *::before,
.d2-forge-overlay *::after {
  box-sizing: border-box;
}

.d2-forge-modal {
  position: relative;
  width: min(1120px, 100%);
  height: min(690px, calc(100vh - 20px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--fg-gold-dim);
  border-radius: 3px;
  background:
    radial-gradient(ellipse at 50% -18%, rgba(130, 90, 36, 0.24), transparent 58%),
    linear-gradient(180deg, #17110b 0%, #0d0906 58%, #080604 100%);
  box-shadow:
    0 0 0 1px #000,
    0 0 0 4px rgba(18, 13, 8, 0.96),
    0 0 0 5px rgba(143, 114, 64, 0.4),
    0 30px 80px rgba(0, 0, 0, 0.94),
    inset 0 1px 0 rgba(226, 199, 126, 0.16);
}

/* Header */
.d2-forge-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--fg-line-strong);
  background: linear-gradient(180deg, rgba(46, 33, 18, 0.55) 0%, rgba(16, 11, 7, 0.4) 100%);
  flex-shrink: 0;
}

.d2-forge-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.d2-forge-title {
  margin: 0;
  font-family: var(--font-heading, "D2Exocet", Georgia, serif);
  font-size: 16px;
  font-weight: 700;
  color: var(--fg-gold-hot);
  letter-spacing: 0.04em;
  white-space: nowrap;
}

.d2-forge-sp-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 2px;
  border: 1px solid rgba(103, 214, 141, 0.45);
  background: rgba(34, 72, 46, 0.55);
  color: #8ee7ad;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  white-space: nowrap;
}

.d2-forge-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.d2-forge-tab {
  padding: 5px 11px;
  border: 1px solid var(--fg-line);
  border-radius: 2px;
  background: rgba(15, 11, 7, 0.85);
  color: var(--fg-ink-dim);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 120ms ease, color 120ms ease, background 120ms ease;
}

.d2-forge-tab:hover {
  border-color: var(--fg-line-strong);
  color: var(--fg-gold);
}

.d2-forge-tab--active {
  border-color: var(--fg-gold);
  background: linear-gradient(180deg, rgba(96, 68, 28, 0.65) 0%, rgba(44, 30, 12, 0.85) 100%);
  color: var(--fg-gold-hot);
  font-weight: 600;
}

.d2-forge-close {
  padding: 4px 10px;
  border: 1px solid var(--fg-line-strong);
  border-radius: 2px;
  background: rgba(24, 15, 10, 0.9);
  color: var(--fg-gold);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.d2-forge-close:hover {
  border-color: var(--fg-gold-hot);
  color: var(--fg-gold-hot);
  background: rgba(68, 28, 20, 0.85);
}

/* 3-Column Isolated Scroll Body */
.d2-forge-body {
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr) 276px;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.d2-forge-col {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.d2-forge-col--catalog {
  border-right: 1px solid var(--fg-line);
  background: rgba(9, 7, 5, 0.72);
}

.d2-forge-col--editor {
  border-right: 1px solid var(--fg-line);
  overflow-y: auto;
  padding: 10px 12px;
  gap: 10px;
}

.d2-forge-col--preview {
  background: rgba(7, 5, 4, 0.84);
  overflow-y: auto;
  padding: 10px 12px;
  gap: 10px;
}

/* Scrollbars */
.d2-forge-overlay ::-webkit-scrollbar {
  width: 7px;
  height: 7px;
}
.d2-forge-overlay ::-webkit-scrollbar-track {
  background: rgba(6, 4, 3, 0.7);
}
.d2-forge-overlay ::-webkit-scrollbar-thumb {
  background: rgba(143, 114, 64, 0.45);
  border-radius: 3px;
}
.d2-forge-overlay ::-webkit-scrollbar-thumb:hover {
  background: rgba(200, 161, 90, 0.72);
}

/* Catalog Column */
.d2-forge-cat-controls {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--fg-line);
  flex-shrink: 0;
}

.d2-forge-cascade {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.d2-forge-cascade__row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 5px;
}

.d2-forge-cascade__label {
  font-size: 10.5px;
  color: var(--fg-ink-dim);
  white-space: nowrap;
}

.d2-forge-cascade__select {
  padding: 3px 6px;
  font-size: 11.5px;
}

.d2-forge-cascade__tiers {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  padding-top: 1px;
}

.d2-forge-cascade__crumb-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 2px 5px;
  border: 1px solid rgba(160, 128, 70, 0.24);
  border-radius: 2px;
  background: rgba(28, 21, 13, 0.72);
  font-size: 10.5px;
  color: var(--fg-gold);
}

.d2-forge-cascade__crumbs {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-wrap: wrap;
  min-width: 0;
}

.d2-forge-cascade__crumb-btn {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--fg-gold);
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
}

.d2-forge-cascade__crumb-btn:hover {
  color: var(--fg-gold-hot);
  text-decoration: underline;
}

.d2-forge-cascade__reset {
  padding: 1px 5px;
  border: 1px solid rgba(160, 128, 70, 0.35);
  border-radius: 2px;
  background: rgba(40, 28, 16, 0.85);
  color: var(--fg-ink-dim);
  font-family: inherit;
  font-size: 10px;
  cursor: pointer;
  flex-shrink: 0;
}

.d2-forge-cascade__reset:hover {
  border-color: var(--fg-gold);
  color: var(--fg-gold-hot);
}

.d2-forge-cat-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--fg-ink-dim);
}

.d2-forge-cat-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.d2-forge-cat-item {
  width: 100%;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--fg-ink);
  font-family: inherit;
  cursor: pointer;
}

.d2-forge-cat-item:hover {
  background: rgba(160, 128, 70, 0.12);
  border-color: rgba(160, 128, 70, 0.25);
}

.d2-forge-cat-item--active {
  background: rgba(143, 114, 64, 0.24);
  border-color: var(--fg-gold);
}

.d2-forge-cat-item__title {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.25;
}

.d2-forge-cat-item__title--unique { color: #d6b26a; }
.d2-forge-cat-item__title--set { color: #36e636; }
.d2-forge-cat-item__title--runeword { color: #e6c173; }
.d2-forge-cat-item__title--base { color: #ece0c2; }

.d2-forge-cat-item__sub {
  font-size: 10.5px;
  color: var(--fg-ink-dim);
  display: flex;
  justify-content: space-between;
  gap: 6px;
}

/* Inputs & Controls */
.d2-forge-input,
.d2-forge-select {
  width: 100%;
  padding: 4px 7px;
  border: 1px solid var(--fg-line-strong);
  border-radius: 2px;
  background: var(--fg-bg-input);
  color: var(--fg-ink);
  font-family: inherit;
  font-size: 12px;
  outline: none;
}

.d2-forge-input:focus,
.d2-forge-select:focus {
  border-color: var(--fg-gold-hot);
}

.d2-forge-input--num {
  width: 66px;
  text-align: right;
}

.d2-forge-input--sm {
  width: 54px;
  padding: 3px 5px;
  text-align: right;
  font-size: 11.5px;
}

.d2-forge-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 10px;
  border: 1px solid var(--fg-line-strong);
  border-radius: 2px;
  background: linear-gradient(180deg, rgba(44, 33, 20, 0.92) 0%, rgba(22, 16, 10, 0.96) 100%);
  color: var(--fg-gold);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.d2-forge-btn:hover:not(:disabled) {
  border-color: var(--fg-gold-hot);
  color: var(--fg-gold-hot);
}

.d2-forge-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.d2-forge-btn--sm {
  padding: 3px 7px;
  font-size: 11px;
}

.d2-forge-btn--primary {
  width: 100%;
  padding: 9px 12px;
  border-color: #d8ae5b;
  background: linear-gradient(180deg, #6b481b 0%, #3d260c 100%);
  color: #fff2c6;
  font-family: var(--font-heading, "D2Exocet", Georgia, serif);
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.04em;
  box-shadow: inset 0 1px 0 rgba(255, 232, 168, 0.35);
}

.d2-forge-btn--primary:hover:not(:disabled) {
  border-color: #ffe39b;
  background: linear-gradient(180deg, #875b22 0%, #4e3110 100%);
  color: #ffffff;
}

.d2-forge-btn--set {
  width: 100%;
  padding: 7px 10px;
  border-color: rgba(54, 230, 54, 0.55);
  background: linear-gradient(180deg, rgba(24, 68, 28, 0.92) 0%, rgba(12, 36, 15, 0.96) 100%);
  color: #88ff88;
  font-weight: 600;
}

.d2-forge-btn--set:hover:not(:disabled) {
  border-color: #77ff77;
  color: #d2ffd2;
}

.d2-forge-btn--danger {
  border-color: rgba(255, 122, 110, 0.38);
  color: #ff9c93;
  background: rgba(45, 16, 14, 0.75);
}

/* Editor Cards */
.d2-forge-card {
  border: 1px solid var(--fg-line);
  border-radius: 3px;
  background: var(--fg-bg-card);
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.d2-forge-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border-bottom: 1px solid rgba(160, 128, 70, 0.16);
  padding-bottom: 5px;
}

.d2-forge-card__title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  color: var(--fg-gold);
  letter-spacing: 0.03em;
}

.d2-forge-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.d2-forge-grid2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px 10px;
}

.d2-forge-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.d2-forge-field__label {
  font-size: 11px;
  color: var(--fg-ink-dim);
}

.d2-forge-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--fg-ink);
  cursor: pointer;
  user-select: none;
}

.d2-forge-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 2px;
  border: 1px solid var(--fg-line);
  background: rgba(25, 19, 12, 0.9);
  font-size: 10.5px;
  color: var(--fg-gold);
}

.d2-forge-pill--btn {
  cursor: pointer;
}

.d2-forge-pill--active {
  border-color: var(--fg-gold);
  background: rgba(120, 86, 36, 0.4);
  color: var(--fg-gold-hot);
}

/* Affix Picker */
.d2-forge-affix-cols {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.d2-forge-affix-box {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--fg-line);
  border-radius: 2px;
  background: rgba(8, 6, 4, 0.78);
  max-height: 196px;
  overflow: hidden;
}

.d2-forge-affix-box__head {
  padding: 4px 7px;
  font-size: 11px;
  font-weight: 600;
  color: var(--fg-gold);
  background: rgba(34, 24, 14, 0.8);
  border-bottom: 1px solid var(--fg-line);
  flex-shrink: 0;
}

.d2-forge-affix-box__list {
  overflow-y: auto;
  padding: 3px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.d2-forge-affix-btn {
  width: 100%;
  text-align: left;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--fg-ink);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.d2-forge-affix-btn:hover:not(:disabled) {
  background: rgba(143, 114, 64, 0.16);
}

.d2-forge-affix-btn--selected {
  background: rgba(88, 120, 210, 0.24);
  border-color: rgba(128, 160, 255, 0.72);
  color: #c5d6ff;
}

.d2-forge-affix-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.d2-forge-affix-btn__top {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  font-weight: 600;
}

.d2-forge-affix-btn__meta {
  font-size: 10px;
  color: var(--fg-ink-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.d2-forge-affix-badge {
  font-size: 9.5px;
  padding: 0 4px;
  border-radius: 2px;
  white-space: nowrap;
}

.d2-forge-affix-badge--conflict {
  background: rgba(160, 48, 36, 0.45);
  color: #ffaaa0;
}

.d2-forge-affix-badge--alvl {
  background: rgba(140, 100, 32, 0.35);
  color: #f0ca75;
}

/* Property Rows */
.d2-forge-prop-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.d2-forge-prop-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 5px 7px;
  border: 1px solid rgba(160, 128, 70, 0.18);
  border-radius: 2px;
  background: rgba(10, 8, 5, 0.72);
}

.d2-forge-prop-row__name {
  flex: 1 1 130px;
  min-width: 110px;
  font-size: 11.5px;
  color: #a9bfff;
  display: flex;
  align-items: center;
  gap: 5px;
}

.d2-forge-prop-row__code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  color: var(--fg-ink-dim);
  background: rgba(255, 255, 255, 0.05);
  padding: 1px 4px;
  border-radius: 2px;
}

.d2-forge-prop-row__range {
  font-size: 10px;
  color: #c8a15a;
}

.d2-forge-prop-row__controls {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.d2-forge-prop-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px;
  border: 1px solid var(--fg-line-strong);
  border-radius: 2px;
  background: rgba(6, 5, 3, 0.9);
}

/* Sockets */
.d2-forge-socket-grid {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.d2-forge-socket-row {
  display: grid;
  grid-template-columns: 54px 82px minmax(0, 1fr);
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
}

/* Live Authentic D2 Tooltip Box */
.d2-forge-tooltip {
  border: 1px solid rgba(190, 154, 88, 0.35);
  background: rgba(0, 0, 0, 0.92);
  padding: 10px 11px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
  line-height: 1.38;
  box-shadow: inset 0 0 18px rgba(0, 0, 0, 0.9);
}

.d2-forge-tooltip__title {
  font-size: 14px;
  font-weight: 700;
}

.d2-forge-tooltip__sub {
  font-size: 12.5px;
}

.d2-forge-tooltip__runes {
  color: #d6b26a;
  font-size: 12px;
}

.d2-forge-tooltip__line--white { color: #f4f1ea; }
.d2-forge-tooltip__line--blue { color: #6969ff; }
.d2-forge-tooltip__line--gold { color: #c8a15a; }
.d2-forge-tooltip__line--green { color: #00e600; }
.d2-forge-tooltip__line--orange { color: #ff8c00; }
.d2-forge-tooltip__line--yellow { color: #ffff60; }
.d2-forge-tooltip__line--red { color: #ff5555; }
.d2-forge-tooltip__line--gray { color: #a0a0a0; }

.d2-forge-status {
  padding: 6px 8px;
  border-radius: 2px;
  font-size: 11px;
  line-height: 1.35;
}

.d2-forge-status--ok {
  border: 1px solid rgba(103, 214, 141, 0.35);
  background: rgba(20, 52, 30, 0.55);
  color: #8ee7ad;
}

.d2-forge-status--warn {
  border: 1px solid rgba(242, 192, 102, 0.42);
  background: rgba(64, 46, 14, 0.58);
  color: #f6cf82;
}

.d2-forge-status--err {
  border: 1px solid rgba(255, 122, 110, 0.45);
  background: rgba(70, 20, 16, 0.65);
  color: #ff9c93;
}

.d2-forge-recent {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.d2-forge-recent__chip {
  padding: 3px 6px;
  border: 1px solid var(--fg-line);
  border-radius: 2px;
  background: rgba(24, 18, 12, 0.85);
  color: var(--fg-ink);
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.d2-forge-recent__chip:hover {
  border-color: var(--fg-gold);
  color: var(--fg-gold-hot);
}

.d2-forge-hint {
  font-size: 11px;
  color: var(--fg-ink-dim);
  line-height: 1.35;
}

/* Compact 800x600 Responsive Adjustments */
@media (max-width: 920px) {
  .d2-forge-overlay {
    padding: 6px;
  }
  .d2-forge-modal {
    height: calc(100vh - 12px);
  }
  .d2-forge-header {
    padding: 7px 10px;
    gap: 6px;
  }
  .d2-forge-title {
    font-size: 14px;
  }
  .d2-forge-tab {
    padding: 4px 7px;
    font-size: 11px;
  }
  .d2-forge-body {
    grid-template-columns: 196px minmax(0, 1fr) 224px;
  }
  .d2-forge-col--editor,
  .d2-forge-col--preview {
    padding: 7px 8px;
    gap: 5px;
  }
  .d2-forge-tooltip {
    padding: 6px 8px;
    font-size: 11px;
    line-height: 1.22;
    gap: 1px;
  }
  .d2-forge-tooltip__title {
    font-size: 12.5px;
  }
  .d2-forge-tooltip__sub,
  .d2-forge-tooltip__runes {
    font-size: 11px;
  }
  .d2-forge-status {
    padding: 4px 6px;
    font-size: 10px;
  }
  .d2-forge-btn--primary {
    padding: 7px 10px;
    font-size: 12px;
  }
  .d2-forge-btn--set {
    padding: 5px 8px;
    font-size: 11.5px;
  }
  .d2-forge-affix-cols {
    grid-template-columns: 1fr;
  }
  .d2-forge-socket-row {
    grid-template-columns: 44px 70px minmax(0, 1fr);
  }
}
`

export function ensureItemForgeStyles(doc: Document | null | undefined): void {
  if (!doc || !doc.head) return
  if (doc.getElementById(STYLE_ELEMENT_ID)) return
  const style = doc.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = FORGE_CSS
  doc.head.appendChild(style)
}

export function removeItemForgeStyles(doc: Document | null | undefined): void {
  if (!doc) return
  const existing = doc.getElementById(STYLE_ELEMENT_ID)
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing)
  }
}
