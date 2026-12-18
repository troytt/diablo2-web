/**
 * Single-Player `.d2s` Save Manager Modal (`src/client/ui/single-player-save-modal.ts`).
 *
 * Strictly Single-Player-only modal allowing players to:
 * - Upload single/multiple `.d2s` files or `.zip` save archives (click or drag & drop)
 * - Inspect 1.13c v96 saves (full `>= 765 B` and 335-byte newly created headers) with explicit
 *   diagnostics for D2R / legacy versions and optional 1-click checksum repair
 * - Resolve name collisions via Overwrite (blocked for active in-game hero) or in-place binary
 *   Rename & Import (updates offset `0x14..0x23` and recalculates checksum)
 * - Download individual `.d2s` files (live in-game state for the active hero, or stored bytes)
 * - Export all local Single-Player saves as a single `.zip` backup archive
 * - Enter a character directly from frontend screens or delete stored characters (two-click confirm)
 */

import type { CharClassId } from '../../netproto/index.ts'
import { isValidCharacterName } from '../frontend/flow-state.ts'
import type { GameLang } from '../i18n/lang.ts'
import {
  extractD2sEntriesFromUploadedFiles,
  inspectD2sBytes,
  packD2sSavesAsZip,
  patchD2sCharacterName,
  sanitizeD2sDownloadFilename,
  suggestUniqueD2sRename,
  type BilingualMessage,
  type D2sSavePreview,
} from '../session/single-player-d2s.ts'
import { closeModalDomOverlay, openModalDomOverlay } from './dom-overlay.ts'

export const SP_SAVE_MODAL_OVERLAY_ID = 'd2-sp-save-modal-overlay'
const SP_SAVE_STYLE_ID = 'd2-sp-save-modal-style'

export interface SinglePlayerSaveRosterEntry {
  readonly name: string
  readonly classId: CharClassId
  readonly level: number
  readonly isExpansion: boolean
  readonly isHardcore: boolean
  readonly isDead: boolean
  readonly progression: number
  readonly activeDifficulty: 0 | 1 | 2
  readonly activeAct: 0 | 1 | 2 | 3 | 4
  readonly byteLength: number
  readonly isActiveInGame: boolean
}

export interface SinglePlayerSaveModalHost {
  readonly getLang: () => GameLang
  readonly isAvailable: () => boolean
  readonly isInGame: () => boolean
  readonly getActiveInGameCharName: () => string | null
  readonly listSaves: () => Promise<readonly SinglePlayerSaveRosterEntry[]>
  readonly importSaveBytes: (bytes: Uint8Array) => Promise<{
    readonly ok: boolean
    readonly charName?: string | undefined
    readonly storageWarning?: string | undefined
    readonly error?: string | undefined
  }>
  readonly exportSaveBytes: (charName: string) => Promise<Uint8Array | null>
  readonly exportLiveInGameSaveBytes: () => Promise<{
    readonly name: string
    readonly bytes: Uint8Array
    readonly storageWarning?: string | undefined
  } | null>
  readonly deleteSave: (charName: string) => Promise<{
    readonly ok: boolean
    readonly storageWarning?: string | undefined
    readonly error?: string | undefined
  }>
  readonly enterCharacter?: ((charName: string) => Promise<void> | void) | undefined
  readonly editSave?: ((charName: string) => Promise<void> | void) | undefined
  readonly downloadFile: (bytes: Uint8Array, filename: string, mimeType: string) => void
  readonly closeOtherModals?: (() => void) | undefined
  readonly onNotify?: ((msg: BilingualMessage, color: 'gold' | 'green' | 'red') => void) | undefined
}

export interface SinglePlayerSaveModalController {
  open(): void
  close(): void
  isOpen(): boolean
  refresh(): void
  getElement(): HTMLElement | null
  destroy(): void
}

type PendingItem =
  | {
      readonly id: number
      readonly kind: 'checksum_repairable'
      readonly fileName: string
      readonly preview: D2sSavePreview
      readonly repairedBytes: Uint8Array
      readonly message: BilingualMessage
    }
  | {
      readonly id: number
      readonly kind: 'conflict'
      readonly fileName: string
      readonly preview: D2sSavePreview
      readonly bytes: Uint8Array
      readonly existing: SinglePlayerSaveRosterEntry
      renameValue: string
    }

const CLASS_LABELS: Readonly<Record<CharClassId, BilingualMessage>> = {
  0: { zh: '亚马逊', en: 'Amazon' },
  1: { zh: '法师', en: 'Sorceress' },
  2: { zh: '死灵法师', en: 'Necromancer' },
  3: { zh: '圣骑士', en: 'Paladin' },
  4: { zh: '野蛮人', en: 'Barbarian' },
  5: { zh: '德鲁伊', en: 'Druid' },
  6: { zh: '刺客', en: 'Assassin' },
}

const DIFF_LABELS: Readonly<Record<0 | 1 | 2, BilingualMessage>> = {
  0: { zh: '普通', en: 'Normal' },
  1: { zh: '噩梦', en: 'Nightmare' },
  2: { zh: '地狱', en: 'Hell' },
}

const MODAL_CSS = `
#${SP_SAVE_MODAL_OVERLAY_ID} {
  --sp-bg: rgba(14, 11, 8, 0.97);
  --sp-bg-card: rgba(24, 19, 13, 0.94);
  --sp-bg-input: rgba(10, 8, 5, 0.96);
  --sp-line: rgba(164, 130, 72, 0.34);
  --sp-line-strong: rgba(206, 166, 94, 0.62);
  --sp-gold: #dfbe78;
  --sp-gold-hot: #ffe2a4;
  --sp-ink: #ebe1cc;
  --sp-ink-dim: #a99b82;
  --sp-green: #69e07a;
  --sp-red: #ff8075;
  position: fixed;
  inset: 0;
  z-index: 10045;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px;
  background: rgba(0, 0, 0, 0.78);
  font-family: var(--font-body, "D2Formal436", "Noto Serif SC", Georgia, serif);
  color: var(--sp-ink);
  box-sizing: border-box;
}

#${SP_SAVE_MODAL_OVERLAY_ID}[hidden] {
  display: none;
}

#${SP_SAVE_MODAL_OVERLAY_ID} *,
#${SP_SAVE_MODAL_OVERLAY_ID} *::before,
#${SP_SAVE_MODAL_OVERLAY_ID} *::after {
  box-sizing: border-box;
}

.d2-sp-save__dialog {
  width: min(740px, 96vw);
  max-height: min(680px, calc(100vh - 28px));
  display: flex;
  flex-direction: column;
  background: var(--sp-bg);
  border: 1px solid var(--sp-line-strong);
  border-radius: 4px;
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.92), inset 0 0 0 1px rgba(223, 190, 120, 0.14);
  overflow: hidden;
}

.d2-sp-save__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--sp-line);
  background: linear-gradient(180deg, #251c12 0%, #15100a 100%);
  flex-shrink: 0;
}

.d2-sp-save__title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.d2-sp-save__title {
  margin: 0;
  font-family: var(--font-display, "D2Exocet", Georgia, serif);
  font-size: 16px;
  font-weight: 700;
  color: var(--sp-gold-hot);
  letter-spacing: 0.03em;
}

.d2-sp-save__badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 2px;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}

.d2-sp-save__badge--sp {
  border: 1px solid rgba(223, 190, 120, 0.55);
  background: rgba(112, 82, 32, 0.35);
  color: var(--sp-gold-hot);
}

.d2-sp-save__badge--exp {
  border: 1px solid rgba(90, 210, 105, 0.45);
  background: rgba(24, 66, 30, 0.55);
  color: #88f097;
}

.d2-sp-save__badge--classic {
  border: 1px solid rgba(160, 148, 125, 0.4);
  background: rgba(54, 48, 38, 0.55);
  color: #d6cbb5;
}

.d2-sp-save__badge--hc {
  border: 1px solid rgba(240, 92, 84, 0.55);
  background: rgba(88, 22, 18, 0.65);
  color: #ff9c94;
}

.d2-sp-save__badge--live {
  border: 1px solid rgba(110, 185, 255, 0.55);
  background: rgba(22, 54, 92, 0.65);
  color: #a4d2ff;
}

.d2-sp-save__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.d2-sp-save__live-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 11px;
  border: 1px solid rgba(223, 190, 120, 0.5);
  border-radius: 3px;
  background: linear-gradient(180deg, rgba(64, 46, 20, 0.52) 0%, rgba(30, 22, 11, 0.72) 100%);
}

.d2-sp-save__live-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.d2-sp-save__live-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--sp-gold-hot);
}

.d2-sp-save__live-sub {
  font-size: 11.5px;
  color: var(--sp-ink-dim);
}

.d2-sp-save__dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 14px 12px;
  border: 1px dashed var(--sp-line-strong);
  border-radius: 4px;
  background: rgba(26, 20, 13, 0.78);
  cursor: pointer;
  text-align: center;
  transition: border-color 120ms ease, background 120ms ease;
}

.d2-sp-save__dropzone:hover,
.d2-sp-save__dropzone--dragover {
  border-color: var(--sp-gold-hot);
  background: rgba(54, 40, 20, 0.65);
}

.d2-sp-save__drop-title {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--sp-gold-hot);
}

.d2-sp-save__drop-hint {
  font-size: 11.5px;
  color: var(--sp-ink-dim);
}

.d2-sp-save__feedback {
  padding: 7px 10px;
  border-radius: 3px;
  font-size: 12px;
  line-height: 1.4;
}

.d2-sp-save__feedback--ok {
  border: 1px solid rgba(105, 224, 122, 0.4);
  background: rgba(20, 52, 28, 0.62);
  color: #9bf0a8;
}

.d2-sp-save__feedback--warn {
  border: 1px solid rgba(235, 186, 84, 0.45);
  background: rgba(68, 48, 16, 0.62);
  color: #fad78c;
}

.d2-sp-save__feedback--err {
  border: 1px solid rgba(255, 120, 110, 0.5);
  background: rgba(74, 20, 16, 0.68);
  color: #ffaaa2;
}

.d2-sp-save__pending-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.d2-sp-save__pending-card {
  border: 1px solid rgba(235, 186, 84, 0.5);
  border-radius: 3px;
  background: rgba(42, 30, 14, 0.72);
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.d2-sp-save__pending-head {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--sp-gold-hot);
}

.d2-sp-save__pending-desc {
  font-size: 11.5px;
  color: var(--sp-ink);
  line-height: 1.4;
}

.d2-sp-save__pending-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.d2-sp-save__input {
  padding: 4px 8px;
  border: 1px solid var(--sp-line-strong);
  border-radius: 2px;
  background: var(--sp-bg-input);
  color: var(--sp-ink);
  font-family: inherit;
  font-size: 12px;
  width: 150px;
  outline: none;
}

.d2-sp-save__input:focus {
  border-color: var(--sp-gold-hot);
}

.d2-sp-save__section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 4px;
  border-bottom: 1px solid rgba(164, 130, 72, 0.24);
  font-size: 12.5px;
  font-weight: 700;
  color: var(--sp-gold);
}

.d2-sp-save__roster {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.d2-sp-save__empty {
  padding: 18px 12px;
  text-align: center;
  color: var(--sp-ink-dim);
  font-size: 12.5px;
  border: 1px solid rgba(164, 130, 72, 0.16);
  border-radius: 3px;
  background: rgba(18, 14, 10, 0.65);
}

.d2-sp-save__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border: 1px solid var(--sp-line);
  border-radius: 3px;
  background: var(--sp-bg-card);
}

.d2-sp-save__row--active {
  border-color: rgba(110, 185, 255, 0.52);
  background: rgba(20, 28, 38, 0.85);
}

.d2-sp-save__row-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 220px;
}

.d2-sp-save__row-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.d2-sp-save__char-name {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--sp-gold-hot);
}

.d2-sp-save__char-name--hc {
  color: var(--sp-red);
}

.d2-sp-save__row-meta {
  font-size: 11.5px;
  color: var(--sp-ink-dim);
}

.d2-sp-save__row-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.d2-sp-save__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 14px;
  border-top: 1px solid var(--sp-line);
  background: rgba(18, 14, 10, 0.96);
  flex-shrink: 0;
}

.d2-sp-save__footer-meta {
  font-size: 11.5px;
  color: var(--sp-ink-dim);
}

.d2-sp-save__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 5px 10px;
  border: 1px solid var(--sp-line-strong);
  border-radius: 2px;
  background: linear-gradient(180deg, rgba(46, 35, 21, 0.94) 0%, rgba(24, 17, 10, 0.98) 100%);
  color: var(--sp-gold);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.d2-sp-save__btn:hover:not(:disabled) {
  border-color: var(--sp-gold-hot);
  color: var(--sp-gold-hot);
}

.d2-sp-save__btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.d2-sp-save__btn--primary {
  border-color: #d8ae5b;
  background: linear-gradient(180deg, #6b481b 0%, #3d260c 100%);
  color: #fff2c6;
  font-weight: 700;
}

.d2-sp-save__btn--primary:hover:not(:disabled) {
  border-color: #ffe39b;
  background: linear-gradient(180deg, #875b22 0%, #4e3110 100%);
  color: #ffffff;
}

.d2-sp-save__btn--green {
  border-color: rgba(90, 210, 105, 0.55);
  background: linear-gradient(180deg, rgba(26, 68, 32, 0.92) 0%, rgba(14, 38, 18, 0.96) 100%);
  color: #9bf0a8;
  font-weight: 600;
}

.d2-sp-save__btn--danger {
  border-color: rgba(255, 122, 110, 0.45);
  background: rgba(54, 18, 15, 0.82);
  color: #ffa299;
}

.d2-sp-save__btn--danger-confirm {
  border-color: #ff7a6e;
  background: rgba(128, 28, 22, 0.92);
  color: #fff0ee;
  font-weight: 700;
}

@media (max-width: 920px) {
  #${SP_SAVE_MODAL_OVERLAY_ID} {
    padding: 8px;
  }
  .d2-sp-save__dialog {
    max-height: calc(100vh - 16px);
  }
  .d2-sp-save__header {
    padding: 8px 10px;
  }
  .d2-sp-save__title {
    font-size: 14px;
  }
  .d2-sp-save__body {
    padding: 9px 10px;
    gap: 8px;
  }
  .d2-sp-save__dropzone {
    padding: 10px 8px;
  }
  .d2-sp-save__footer {
    padding: 7px 10px;
  }
}
`

function ensureStyles(doc: Document): void {
  if (!doc.head || doc.getElementById(SP_SAVE_STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = SP_SAVE_STYLE_ID
  style.textContent = MODAL_CSS
  doc.head.appendChild(style)
}

function removeStyles(doc: Document | null): void {
  const existing = doc?.getElementById(SP_SAVE_STYLE_ID)
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing)
  }
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

function formatDateTag(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}${m}${d}`
}

export function createSinglePlayerSaveModal(
  host: SinglePlayerSaveModalHost,
  doc: Document | null = typeof document !== 'undefined' ? document : null,
): SinglePlayerSaveModalController {
  let overlayEl: HTMLDivElement | null = null
  let dialogEl: HTMLDivElement | null = null
  let isOpenState = false
  let destroyed = false
  let roster: readonly SinglePlayerSaveRosterEntry[] = []
  let pendingQueue: PendingItem[] = []
  let nextPendingId = 1
  let pendingDeleteName: string | null = null
  let feedback: { readonly kind: 'ok' | 'warn' | 'err'; readonly text: string } | null = null
  let busy = false

  const t = (zh: string, en: string): string => (host.getLang() === 'en' ? en : zh)
  const pick = (msg: BilingualMessage): string => (host.getLang() === 'en' ? msg.en : msg.zh)

  const classLabel = (classId: CharClassId): string => {
    const entry = CLASS_LABELS[classId] ?? CLASS_LABELS[0]
    return pick(entry)
  }

  const diffLabel = (diff: 0 | 1 | 2): string => {
    const entry = DIFF_LABELS[diff] ?? DIFF_LABELS[0]
    return pick(entry)
  }

  const setFeedback = (kind: 'ok' | 'warn' | 'err', text: string): void => {
    feedback = { kind, text }
  }

  const handleGlobalKeydown = (ev: KeyboardEvent): void => {
    if (!isOpenState) return
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      close()
    }
  }

  const reloadRoster = async (): Promise<void> => {
    roster = await host.listSaves()
    if (
      pendingDeleteName &&
      !roster.some((c) => c.name.toLowerCase() === pendingDeleteName!.toLowerCase())
    ) {
      pendingDeleteName = null
    }
  }

  const collectUsedLowerNames = (): Set<string> => {
    const used = new Set<string>()
    for (const c of roster) used.add(c.name.toLowerCase())
    for (const p of pendingQueue) {
      if (p.kind === 'conflict' && p.renameValue.trim()) {
        used.add(p.renameValue.trim().toLowerCase())
      }
    }
    return used
  }

  const handleUploadedFiles = async (fileList: FileList | readonly File[]): Promise<void> => {
    if (busy || !host.isAvailable()) return
    const files = Array.from(fileList)
    if (files.length === 0) return
    busy = true
    pendingDeleteName = null
    renderModal()

    try {
      const loadedFiles: { readonly name: string; readonly bytes: Uint8Array }[] = []
      for (const f of files) {
        const ab = await f.arrayBuffer()
        loadedFiles.push({ name: f.name, bytes: new Uint8Array(ab) })
      }
      const extracted = await extractD2sEntriesFromUploadedFiles(loadedFiles)
      await reloadRoster()

      const importedNames: string[] = []
      const errorMsgs: string[] = extracted.errors.map((e) => `${e.fileName}: ${pick(e.message)}`)
      let storageWarning: string | undefined
      let addedConflicts = 0
      let addedRepairables = 0

      for (const candidate of extracted.entries) {
        const res = inspectD2sBytes(candidate.bytes, candidate.fileName)
        if (!res.ok) {
          if (res.kind === 'checksum_repairable') {
            pendingQueue.push({
              id: nextPendingId++,
              kind: 'checksum_repairable',
              fileName: candidate.fileName,
              preview: res.preview,
              repairedBytes: res.repairedBytes,
              message: res.message,
            })
            addedRepairables++
          } else {
            errorMsgs.push(`${candidate.fileName}: ${pick(res.message)}`)
          }
          continue
        }

        const existing = roster.find(
          (c) => c.name.toLowerCase() === res.preview.name.toLowerCase(),
        )
        if (existing) {
          const used = collectUsedLowerNames()
          pendingQueue.push({
            id: nextPendingId++,
            kind: 'conflict',
            fileName: candidate.fileName,
            preview: res.preview,
            bytes: res.bytes,
            existing,
            renameValue: suggestUniqueD2sRename(res.preview.name, used),
          })
          addedConflicts++
          continue
        }

        const imp = await host.importSaveBytes(res.bytes)
        if (imp.ok) {
          importedNames.push(imp.charName ?? res.preview.name)
          if (imp.storageWarning) storageWarning = imp.storageWarning
          await reloadRoster()
        } else {
          errorMsgs.push(`${candidate.fileName}: ${imp.error ?? t('导入失败', 'Import failed')}`)
        }
      }

      if (importedNames.length > 0) {
        host.onNotify?.(
          {
            zh: `已导入单机存档：${importedNames.join('、')}`,
            en: `Imported Single-Player save(s): ${importedNames.join(', ')}`,
          },
          'green',
        )
      }

      const parts: string[] = []
      if (importedNames.length > 0) {
        parts.push(
          t(
            `成功导入 ${importedNames.length} 个存档（${importedNames.join('、')}）`,
            `Imported ${importedNames.length} save(s): ${importedNames.join(', ')}`,
          ),
        )
      }
      if (addedConflicts > 0) {
        parts.push(
          t(
            `${addedConflicts} 个存档存在同名冲突，请在下方选择覆盖或重命名`,
            `${addedConflicts} save(s) conflicted with existing character names — choose Overwrite or Rename below`,
          ),
        )
      }
      if (addedRepairables > 0) {
        parts.push(
          t(
            `${addedRepairables} 个存档校验和不匹配，可在下方修复校验和后导入`,
            `${addedRepairables} save(s) have a checksum mismatch — repair below to import`,
          ),
        )
      }
      if (storageWarning) {
        parts.push(storageWarning)
      }
      if (errorMsgs.length > 0) {
        parts.push(errorMsgs.join('；'))
      }

      if (parts.length > 0) {
        const kind: 'ok' | 'warn' | 'err' =
          errorMsgs.length > 0 && importedNames.length === 0 && addedConflicts === 0 && addedRepairables === 0
            ? 'err'
            : errorMsgs.length > 0 || addedConflicts > 0 || addedRepairables > 0 || Boolean(storageWarning)
              ? 'warn'
              : 'ok'
        setFeedback(kind, parts.join(' | '))
      }
    } catch (err) {
      setFeedback('err', err instanceof Error ? err.message : String(err))
    } finally {
      busy = false
      renderModal()
    }
  }

  const resolveChecksumRepair = async (itemId: number): Promise<void> => {
    const idx = pendingQueue.findIndex((p) => p.id === itemId && p.kind === 'checksum_repairable')
    if (idx < 0) return
    const item = pendingQueue[idx]!
    if (item.kind !== 'checksum_repairable') return
    pendingQueue.splice(idx, 1)

    await reloadRoster()
    const existing = roster.find(
      (c) => c.name.toLowerCase() === item.preview.name.toLowerCase(),
    )
    if (existing) {
      const used = collectUsedLowerNames()
      pendingQueue.unshift({
        id: nextPendingId++,
        kind: 'conflict',
        fileName: item.fileName,
        preview: item.preview,
        bytes: item.repairedBytes,
        existing,
        renameValue: suggestUniqueD2sRename(item.preview.name, used),
      })
      setFeedback(
        'warn',
        t(
          `校验和已修复，但角色名「${item.preview.name}」已存在，请选择覆盖或重命名`,
          `Checksum repaired, but "${item.preview.name}" already exists — choose Overwrite or Rename`,
        ),
      )
      renderModal()
      return
    }

    const imp = await host.importSaveBytes(item.repairedBytes)
    await reloadRoster()
    if (imp.ok) {
      const name = imp.charName ?? item.preview.name
      setFeedback(
        imp.storageWarning ? 'warn' : 'ok',
        imp.storageWarning
          ? `${t(`已修复校验和并导入「${name}」`, `Repaired checksum and imported "${name}"`)} | ${imp.storageWarning}`
          : t(`已修复校验和并导入「${name}」`, `Repaired checksum and imported "${name}"`),
      )
      host.onNotify?.(
        {
          zh: `已修复并导入单机存档：${name}`,
          en: `Repaired & imported Single-Player save: ${name}`,
        },
        'green',
      )
    } else {
      setFeedback('err', imp.error ?? t('导入失败', 'Import failed'))
    }
    renderModal()
  }

  const resolveConflictOverwrite = async (itemId: number): Promise<void> => {
    const idx = pendingQueue.findIndex((p) => p.id === itemId && p.kind === 'conflict')
    if (idx < 0) return
    const item = pendingQueue[idx]!
    if (item.kind !== 'conflict') return

    const activeName = host.getActiveInGameCharName()
    if (
      host.isInGame() &&
      activeName &&
      activeName.toLowerCase() === item.existing.name.toLowerCase()
    ) {
      setFeedback(
        'err',
        t(
          `角色「${activeName}」正在游戏中，不能直接覆盖；请先保存并退出游戏，或选择「重命名并导入」`,
          `Character "${activeName}" is currently in-game and cannot be overwritten; Save & Exit first or use Rename & Import`,
        ),
      )
      renderModal()
      return
    }

    pendingQueue.splice(idx, 1)
    const imp = await host.importSaveBytes(item.bytes)
    await reloadRoster()
    if (imp.ok) {
      const name = imp.charName ?? item.preview.name
      setFeedback(
        imp.storageWarning ? 'warn' : 'ok',
        imp.storageWarning
          ? `${t(`已覆盖存档「${name}」`, `Overwrote save "${name}"`)} | ${imp.storageWarning}`
          : t(`已覆盖存档「${name}」`, `Overwrote save "${name}"`),
      )
      host.onNotify?.(
        { zh: `已覆盖单机存档：${name}`, en: `Overwrote Single-Player save: ${name}` },
        'gold',
      )
    } else {
      setFeedback('err', imp.error ?? t('覆盖导入失败', 'Overwrite failed'))
    }
    renderModal()
  }

  const resolveConflictRename = async (itemId: number): Promise<void> => {
    const idx = pendingQueue.findIndex((p) => p.id === itemId && p.kind === 'conflict')
    if (idx < 0) return
    const item = pendingQueue[idx]!
    if (item.kind !== 'conflict') return

    const nextName = item.renameValue.trim()
    if (!isValidCharacterName(nextName)) {
      setFeedback(
        'err',
        t(
          '角色名不合法：需 2–15 位英文字母，最多包含一个 "-" 或 "_"，且首尾必须为字母',
          'Invalid name: 2–15 letters, at most one "-" or "_", must start and end with a letter',
        ),
      )
      renderModal()
      return
    }

    await reloadRoster()
    if (roster.some((c) => c.name.toLowerCase() === nextName.toLowerCase())) {
      setFeedback(
        'err',
        t(`角色名「${nextName}」已存在，请换一个名称`, `Name "${nextName}" already exists`),
      )
      renderModal()
      return
    }

    try {
      const renamedBytes = patchD2sCharacterName(item.bytes, nextName)
      pendingQueue.splice(idx, 1)
      const imp = await host.importSaveBytes(renamedBytes)
      await reloadRoster()
      if (imp.ok) {
        const finalName = imp.charName ?? nextName
        setFeedback(
          imp.storageWarning ? 'warn' : 'ok',
          imp.storageWarning
            ? `${t(`已重命名并导入为「${finalName}」`, `Renamed and imported as "${finalName}"`)} | ${imp.storageWarning}`
            : t(`已重命名并导入为「${finalName}」`, `Renamed and imported as "${finalName}"`),
        )
        host.onNotify?.(
          {
            zh: `已导入单机存档：${finalName}`,
            en: `Imported Single-Player save: ${finalName}`,
          },
          'green',
        )
      } else {
        setFeedback('err', imp.error ?? t('重命名导入失败', 'Rename import failed'))
      }
    } catch (err) {
      setFeedback('err', err instanceof Error ? err.message : String(err))
    }
    renderModal()
  }

  const handleDownloadLive = async (): Promise<void> => {
    try {
      const res = await host.exportLiveInGameSaveBytes()
      if (!res) {
        setFeedback('err', t('当前不在单机游戏中，无法导出实时存档', 'No active Single-Player game'))
        renderModal()
        return
      }
      const filename = sanitizeD2sDownloadFilename(res.name)
      host.downloadFile(res.bytes, filename, 'application/octet-stream')
      await reloadRoster()
      setFeedback(
        res.storageWarning ? 'warn' : 'ok',
        res.storageWarning
          ? `${t(`已保存并下载实时存档：${filename} (${formatByteSize(res.bytes.byteLength)})`, `Saved & downloaded live save: ${filename} (${formatByteSize(res.bytes.byteLength)})`)} | ${res.storageWarning}`
          : t(
              `已保存并下载实时存档：${filename} (${formatByteSize(res.bytes.byteLength)})`,
              `Saved & downloaded live save: ${filename} (${formatByteSize(res.bytes.byteLength)})`,
            ),
      )
      host.onNotify?.(
        { zh: `已下载实时存档：${filename}`, en: `Downloaded live save: ${filename}` },
        'gold',
      )
      renderModal()
    } catch (err) {
      setFeedback('err', err instanceof Error ? err.message : String(err))
      renderModal()
    }
  }

  const handleDownloadOne = async (entry: SinglePlayerSaveRosterEntry): Promise<void> => {
    if (entry.isActiveInGame && host.isInGame()) {
      await handleDownloadLive()
      return
    }
    try {
      const bytes = await host.exportSaveBytes(entry.name)
      if (!bytes || bytes.byteLength === 0) {
        setFeedback(
          'err',
          t(`未找到角色「${entry.name}」的存档数据`, `Save data for "${entry.name}" not found`),
        )
        renderModal()
        return
      }
      const filename = sanitizeD2sDownloadFilename(entry.name)
      host.downloadFile(bytes, filename, 'application/octet-stream')
      setFeedback(
        'ok',
        t(
          `已下载存档：${filename} (${formatByteSize(bytes.byteLength)})`,
          `Downloaded save: ${filename} (${formatByteSize(bytes.byteLength)})`,
        ),
      )
      host.onNotify?.(
        { zh: `已下载存档：${filename}`, en: `Downloaded save: ${filename}` },
        'gold',
      )
      renderModal()
    } catch (err) {
      setFeedback('err', err instanceof Error ? err.message : String(err))
      renderModal()
    }
  }

  const handleDownloadAllZip = async (): Promise<void> => {
    try {
      await reloadRoster()
      if (roster.length === 0) return
      const activeName = host.getActiveInGameCharName()
      let liveExport: { readonly name: string; readonly bytes: Uint8Array } | null = null
      if (host.isInGame() && activeName) {
        const live = await host.exportLiveInGameSaveBytes()
        if (live) liveExport = { name: live.name, bytes: live.bytes }
      }
      const entries: { readonly name: string; readonly bytes: Uint8Array }[] = []
      for (const item of roster) {
        if (liveExport && item.name.toLowerCase() === liveExport.name.toLowerCase()) {
          entries.push({ name: item.name, bytes: liveExport.bytes })
          continue
        }
        const bytes = await host.exportSaveBytes(item.name)
        if (bytes && bytes.byteLength > 0) {
          entries.push({ name: item.name, bytes })
        }
      }
      if (entries.length === 0) return
      const zipBytes = packD2sSavesAsZip(entries)
      const filename = `diablo2-sp-saves-${formatDateTag()}.zip`
      host.downloadFile(zipBytes, filename, 'application/zip')
      setFeedback(
        'ok',
        t(
          `已打包下载 ${entries.length} 个单机存档：${filename} (${formatByteSize(zipBytes.byteLength)})`,
          `Exported ${entries.length} save(s) as ${filename} (${formatByteSize(zipBytes.byteLength)})`,
        ),
      )
      host.onNotify?.(
        { zh: `已打包导出 ${entries.length} 个单机存档`, en: `Exported ${entries.length} SP saves (.zip)` },
        'gold',
      )
      renderModal()
    } catch (err) {
      setFeedback('err', err instanceof Error ? err.message : String(err))
      renderModal()
    }
  }

  const handleDeleteOne = async (entry: SinglePlayerSaveRosterEntry): Promise<void> => {
    if (entry.isActiveInGame && host.isInGame()) return
    if (pendingDeleteName?.toLowerCase() !== entry.name.toLowerCase()) {
      pendingDeleteName = entry.name
      renderModal()
      return
    }
    pendingDeleteName = null
    const res = await host.deleteSave(entry.name)
    await reloadRoster()
    if (res.ok) {
      setFeedback(
        res.storageWarning ? 'warn' : 'ok',
        res.storageWarning
          ? `${t(`已删除存档「${entry.name}」`, `Deleted save "${entry.name}"`)} | ${res.storageWarning}`
          : t(`已删除存档「${entry.name}」`, `Deleted save "${entry.name}"`),
      )
    } else {
      setFeedback('err', res.error ?? t('删除失败', 'Delete failed'))
    }
    renderModal()
  }

  const mountDom = (): void => {
    if (!doc || !doc.body || overlayEl) return
    ensureStyles(doc)
    const existing = doc.getElementById(SP_SAVE_MODAL_OVERLAY_ID)
    if (existing) existing.remove()

    const overlay = doc.createElement('div')
    overlay.id = SP_SAVE_MODAL_OVERLAY_ID
    overlay.setAttribute('data-d2-modal-overlay', 'sp-save-manager')
    closeModalDomOverlay(overlay)
    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) close()
    })

    const dialog = doc.createElement('div')
    dialog.className = 'd2-sp-save__dialog'
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    overlay.appendChild(dialog)
    doc.body.appendChild(overlay)

    overlayEl = overlay
    dialogEl = dialog

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', handleGlobalKeydown, true)
    }
  }

  const renderModal = (): void => {
    if (!doc || !dialogEl) return
    dialogEl.innerHTML = ''

    // Header
    const header = doc.createElement('div')
    header.className = 'd2-sp-save__header'
    const titleWrap = doc.createElement('div')
    titleWrap.className = 'd2-sp-save__title-wrap'
    const titleEl = doc.createElement('h3')
    titleEl.className = 'd2-sp-save__title'
    titleEl.textContent = t('单机存档管理 (.d2s)', 'Single-Player Save Manager (.d2s)')
    const spBadge = doc.createElement('span')
    spBadge.className = 'd2-sp-save__badge d2-sp-save__badge--sp'
    spBadge.textContent = t('仅单机', 'SP Only')
    titleWrap.append(titleEl, spBadge)

    const closeBtn = doc.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'd2-sp-save__btn'
    closeBtn.dataset['spSaveClose'] = 'true'
    closeBtn.textContent = t('关闭 (Esc)', 'Close (Esc)')
    closeBtn.addEventListener('click', close)
    header.append(titleWrap, closeBtn)
    dialogEl.appendChild(header)

    // Scrollable Body
    const body = doc.createElement('div')
    body.className = 'd2-sp-save__body'

    // Live in-game quick export banner
    const activeCharName = host.getActiveInGameCharName()
    if (host.isInGame() && activeCharName) {
      const activeEntry = roster.find(
        (c) => c.name.toLowerCase() === activeCharName.toLowerCase(),
      )
      const liveBanner = doc.createElement('div')
      liveBanner.className = 'd2-sp-save__live-banner'
      const liveInfo = doc.createElement('div')
      liveInfo.className = 'd2-sp-save__live-info'
      const liveTitle = doc.createElement('div')
      liveTitle.className = 'd2-sp-save__live-title'
      liveTitle.textContent = activeEntry
        ? t(
            `当前游戏中：${activeEntry.name}（Lv.${activeEntry.level} ${classLabel(activeEntry.classId)}）`,
            `Active In-Game: ${activeEntry.name} (Lv.${activeEntry.level} ${classLabel(activeEntry.classId)})`,
          )
        : t(`当前游戏中：${activeCharName}`, `Active In-Game: ${activeCharName}`)
      const liveSub = doc.createElement('div')
      liveSub.className = 'd2-sp-save__live-sub'
      liveSub.textContent = t(
        '无需退出游戏，直接导出最新角色进度并同步保存到浏览器本地',
        'Export live progress without leaving the game and sync to browser storage',
      )
      liveInfo.append(liveTitle, liveSub)

      const liveBtn = doc.createElement('button')
      liveBtn.type = 'button'
      liveBtn.className = 'd2-sp-save__btn d2-sp-save__btn--primary'
      liveBtn.dataset['spSaveLiveExport'] = 'true'
      liveBtn.textContent = t('保存并下载当前角色 (.d2s)', 'Save & Download Live .d2s')
      liveBtn.addEventListener('click', () => {
        void handleDownloadLive()
      })
      liveBanner.append(liveInfo, liveBtn)
      body.appendChild(liveBanner)
    }

    // Upload Dropzone
    const dropZone = doc.createElement('label')
    dropZone.className = 'd2-sp-save__dropzone'
    dropZone.dataset['spSaveDropzone'] = 'true'
    const dropTitle = doc.createElement('div')
    dropTitle.className = 'd2-sp-save__drop-title'
    dropTitle.textContent = busy
      ? t('正在解析与校验存档...', 'Inspecting and validating saves...')
      : t(
          '点击选择或拖拽 .d2s / .zip 存档文件到此处上传',
          'Click to choose or drag & drop .d2s / .zip save files here',
        )
    const dropHint = doc.createElement('div')
    dropHint.className = 'd2-sp-save__drop-hint'
    dropHint.textContent = t(
      '支持暗黑 2 原版 v1.10–1.14d (v96) 完整存档与 335B 新建头存档，支持批量导入；仅保存在本机浏览器',
      'Supports Diablo II v1.10–1.14d (v96) full & 335B fresh header saves, batch upload & .zip; stored locally in browser only',
    )
    const fileInput = doc.createElement('input')
    fileInput.type = 'file'
    fileInput.accept = '.d2s,.zip'
    fileInput.multiple = true
    fileInput.style.display = 'none'
    fileInput.dataset['spSaveFileInput'] = 'true'
    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files.length > 0) {
        const picked = Array.from(fileInput.files)
        fileInput.value = ''
        void handleUploadedFiles(picked)
      }
    })
    dropZone.addEventListener('dragover', (ev) => {
      ev.preventDefault()
      dropZone.classList.add('d2-sp-save__dropzone--dragover')
    })
    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('d2-sp-save__dropzone--dragover')
    })
    dropZone.addEventListener('drop', (ev) => {
      ev.preventDefault()
      dropZone.classList.remove('d2-sp-save__dropzone--dragover')
      const dropped = ev.dataTransfer?.files
      if (dropped && dropped.length > 0) {
        void handleUploadedFiles(dropped)
      }
    })
    dropZone.append(dropTitle, dropHint, fileInput)
    body.appendChild(dropZone)

    // Feedback bar
    if (feedback) {
      const fbEl = doc.createElement('div')
      fbEl.className = `d2-sp-save__feedback d2-sp-save__feedback--${feedback.kind}`
      fbEl.dataset['spSaveFeedback'] = feedback.kind
      fbEl.textContent = feedback.text
      body.appendChild(fbEl)
    }

    // Pending Resolution Queue (checksum repair & name conflicts)
    if (pendingQueue.length > 0) {
      const pendingWrap = doc.createElement('div')
      pendingWrap.className = 'd2-sp-save__pending-list'
      pendingWrap.dataset['spSavePendingCount'] = String(pendingQueue.length)

      for (const item of pendingQueue) {
        const card = doc.createElement('div')
        card.className = 'd2-sp-save__pending-card'
        card.dataset['spSavePendingKind'] = item.kind

        const head = doc.createElement('div')
        head.className = 'd2-sp-save__pending-head'
        const desc = doc.createElement('div')
        desc.className = 'd2-sp-save__pending-desc'
        const actions = doc.createElement('div')
        actions.className = 'd2-sp-save__pending-actions'

        if (item.kind === 'checksum_repairable') {
          head.textContent = t(
            `校验和待修复：${item.preview.name}（${item.fileName}）`,
            `Checksum Mismatch: ${item.preview.name} (${item.fileName})`,
          )
          desc.textContent = `${pick(item.message)} (${classLabel(item.preview.classId)} Lv.${item.preview.level}, ${formatByteSize(item.preview.byteLength)})`

          const repairBtn = doc.createElement('button')
          repairBtn.type = 'button'
          repairBtn.className = 'd2-sp-save__btn d2-sp-save__btn--primary'
          repairBtn.dataset['spSaveRepairBtn'] = String(item.id)
          repairBtn.textContent = t('修复校验和并导入', 'Fix Checksum & Import')
          repairBtn.addEventListener('click', () => {
            void resolveChecksumRepair(item.id)
          })

          const cancelBtn = doc.createElement('button')
          cancelBtn.type = 'button'
          cancelBtn.className = 'd2-sp-save__btn'
          cancelBtn.textContent = t('忽略', 'Dismiss')
          cancelBtn.addEventListener('click', () => {
            pendingQueue = pendingQueue.filter((p) => p.id !== item.id)
            renderModal()
          })
          actions.append(repairBtn, cancelBtn)
        } else {
          const isLockedActive =
            host.isInGame() &&
            activeCharName !== null &&
            activeCharName.toLowerCase() === item.existing.name.toLowerCase()
          head.textContent = t(
            `角色名冲突：${item.preview.name}（${item.fileName}）`,
            `Name Conflict: ${item.preview.name} (${item.fileName})`,
          )
          desc.textContent = t(
            `本地已有：Lv.${item.existing.level} ${classLabel(item.existing.classId)} (${formatByteSize(item.existing.byteLength)}) ｜ 待导入：Lv.${item.preview.level} ${classLabel(item.preview.classId)} (${formatByteSize(item.preview.byteLength)})${isLockedActive ? ' — 该角色当前正在游戏中，不可直接覆盖，可重命名导入' : ''}`,
            `Existing: Lv.${item.existing.level} ${classLabel(item.existing.classId)} (${formatByteSize(item.existing.byteLength)}) | Incoming: Lv.${item.preview.level} ${classLabel(item.preview.classId)} (${formatByteSize(item.preview.byteLength)})${isLockedActive ? ' — currently active in-game, cannot overwrite directly; rename instead' : ''}`,
          )

          const overwriteBtn = doc.createElement('button')
          overwriteBtn.type = 'button'
          overwriteBtn.className = 'd2-sp-save__btn d2-sp-save__btn--danger'
          overwriteBtn.dataset['spSaveOverwriteBtn'] = item.preview.name
          overwriteBtn.disabled = isLockedActive
          overwriteBtn.textContent = t('覆盖原存档', 'Overwrite')
          overwriteBtn.addEventListener('click', () => {
            void resolveConflictOverwrite(item.id)
          })

          const renameInput = doc.createElement('input')
          renameInput.type = 'text'
          renameInput.className = 'd2-sp-save__input'
          renameInput.maxLength = 15
          renameInput.value = item.renameValue
          renameInput.placeholder = t('新角色名 (2-15字母)', 'New name (2-15 letters)')
          renameInput.dataset['spSaveRenameInput'] = item.preview.name
          renameInput.addEventListener('input', () => {
            item.renameValue = renameInput.value
          })

          const renameBtn = doc.createElement('button')
          renameBtn.type = 'button'
          renameBtn.className = 'd2-sp-save__btn d2-sp-save__btn--primary'
          renameBtn.dataset['spSaveRenameBtn'] = item.preview.name
          renameBtn.textContent = t('重命名并导入', 'Rename & Import')
          renameBtn.addEventListener('click', () => {
            void resolveConflictRename(item.id)
          })

          const cancelBtn = doc.createElement('button')
          cancelBtn.type = 'button'
          cancelBtn.className = 'd2-sp-save__btn'
          cancelBtn.textContent = t('取消', 'Cancel')
          cancelBtn.addEventListener('click', () => {
            pendingQueue = pendingQueue.filter((p) => p.id !== item.id)
            renderModal()
          })
          actions.append(overwriteBtn, renameInput, renameBtn, cancelBtn)
        }

        card.append(head, desc, actions)
        pendingWrap.appendChild(card)
      }
      body.appendChild(pendingWrap)
    }

    // Roster Section
    const secHead = doc.createElement('div')
    secHead.className = 'd2-sp-save__section-head'
    const secTitle = doc.createElement('span')
    secTitle.textContent = t(
      `本地单机角色存档（${roster.length}）`,
      `Local Single-Player Saves (${roster.length})`,
    )
    secHead.appendChild(secTitle)
    body.appendChild(secHead)

    const rosterEl = doc.createElement('div')
    rosterEl.className = 'd2-sp-save__roster'
    rosterEl.dataset['spSaveRoster'] = 'true'

    if (roster.length === 0) {
      const emptyEl = doc.createElement('div')
      emptyEl.className = 'd2-sp-save__empty'
      emptyEl.textContent = t(
        '暂无本地单机存档。可点击上方上传 PC 版 .d2s 存档，或在单机界面创建新角色。',
        'No local Single-Player saves yet. Upload a .d2s file above or create a new character.',
      )
      rosterEl.appendChild(emptyEl)
    } else {
      for (const entry of roster) {
        const row = doc.createElement('div')
        row.className = `d2-sp-save__row${entry.isActiveInGame ? ' d2-sp-save__row--active' : ''}`
        row.dataset['spSaveRow'] = entry.name

        const main = doc.createElement('div')
        main.className = 'd2-sp-save__row-main'
        const top = doc.createElement('div')
        top.className = 'd2-sp-save__row-top'

        const nameEl = doc.createElement('span')
        nameEl.className = `d2-sp-save__char-name${entry.isHardcore ? ' d2-sp-save__char-name--hc' : ''}`
        nameEl.textContent = entry.name
        top.appendChild(nameEl)

        const expBadge = doc.createElement('span')
        expBadge.className = `d2-sp-save__badge ${entry.isExpansion ? 'd2-sp-save__badge--exp' : 'd2-sp-save__badge--classic'}`
        expBadge.textContent = entry.isExpansion ? t('资料片', 'Expansion') : t('经典', 'Classic')
        top.appendChild(expBadge)

        if (entry.isHardcore) {
          const hcBadge = doc.createElement('span')
          hcBadge.className = 'd2-sp-save__badge d2-sp-save__badge--hc'
          hcBadge.textContent = entry.isDead ? t('专家·已阵亡', 'HC · Dead') : t('专家', 'Hardcore')
          top.appendChild(hcBadge)
        }
        if (entry.isActiveInGame) {
          const liveBadge = doc.createElement('span')
          liveBadge.className = 'd2-sp-save__badge d2-sp-save__badge--live'
          liveBadge.textContent = t('当前游戏中', 'In-Game')
          top.appendChild(liveBadge)
        }

        const meta = doc.createElement('div')
        meta.className = 'd2-sp-save__row-meta'
        meta.textContent = `Lv.${entry.level} ${classLabel(entry.classId)} · ${diffLabel(entry.activeDifficulty)} · Act ${entry.activeAct + 1} · ${formatByteSize(entry.byteLength)}`
        main.append(top, meta)

        const rowActions = doc.createElement('div')
        rowActions.className = 'd2-sp-save__row-actions'

        if (!host.isInGame() && host.enterCharacter) {
          const playBtn = doc.createElement('button')
          playBtn.type = 'button'
          playBtn.className = 'd2-sp-save__btn d2-sp-save__btn--green'
          playBtn.dataset['spSavePlay'] = entry.name
          playBtn.textContent = t('进入游戏', 'Play')
          playBtn.addEventListener('click', () => {
            close()
            void host.enterCharacter?.(entry.name)
          })
          rowActions.appendChild(playBtn)
        }

        if (host.editSave) {
          const editBtn = doc.createElement('button')
          editBtn.type = 'button'
          editBtn.className = 'd2-sp-save__btn'
          editBtn.dataset['spSaveEdit'] = entry.name
          const blockedInGame = host.isInGame()
          editBtn.disabled = blockedInGame
          editBtn.title = blockedInGame
            ? t('请先退回人物选择界面后再修改存档', 'Return to Character Select to edit saves')
            : t('打开单机存档修改器（属性/技能/小站/任务）', 'Open SP Save Editor (Stats/Skills/Waypoints/Quests)')
          editBtn.textContent = t('修改人物', 'Edit')
          editBtn.addEventListener('click', () => {
            close()
            void host.editSave?.(entry.name)
          })
          rowActions.appendChild(editBtn)
        }

        const dlBtn = doc.createElement('button')
        dlBtn.type = 'button'
        dlBtn.className = 'd2-sp-save__btn d2-sp-save__btn--primary'
        dlBtn.dataset['spSaveDownload'] = entry.name
        dlBtn.textContent = entry.isActiveInGame
          ? t('下载实时 .d2s', 'Download Live .d2s')
          : t('下载 .d2s', 'Download .d2s')
        dlBtn.addEventListener('click', () => {
          void handleDownloadOne(entry)
        })
        rowActions.appendChild(dlBtn)

        const isConfirmingDelete =
          pendingDeleteName?.toLowerCase() === entry.name.toLowerCase()
        const delBtn = doc.createElement('button')
        delBtn.type = 'button'
        delBtn.className = `d2-sp-save__btn ${isConfirmingDelete ? 'd2-sp-save__btn--danger-confirm' : 'd2-sp-save__btn--danger'}`
        delBtn.dataset['spSaveDelete'] = entry.name
        delBtn.disabled = entry.isActiveInGame && host.isInGame()
        delBtn.textContent = isConfirmingDelete ? t('确认删除?', 'Confirm?') : t('删除', 'Delete')
        delBtn.addEventListener('click', () => {
          void handleDeleteOne(entry)
        })
        rowActions.appendChild(delBtn)

        row.append(main, rowActions)
        rosterEl.appendChild(row)
      }
    }
    body.appendChild(rosterEl)
    dialogEl.appendChild(body)

    // Footer
    const footer = doc.createElement('div')
    footer.className = 'd2-sp-save__footer'
    const totalBytes = roster.reduce((sum, item) => sum + item.byteLength, 0)
    const footerMeta = doc.createElement('div')
    footerMeta.className = 'd2-sp-save__footer-meta'
    footerMeta.textContent = t(
      `共 ${roster.length} 个角色 · 本地占用 ${formatByteSize(totalBytes)}`,
      `${roster.length} character(s) · ${formatByteSize(totalBytes)} stored locally`,
    )
    const exportAllBtn = doc.createElement('button')
    exportAllBtn.type = 'button'
    exportAllBtn.className = 'd2-sp-save__btn'
    exportAllBtn.dataset['spSaveExportAll'] = 'true'
    exportAllBtn.disabled = roster.length === 0
    exportAllBtn.textContent = t('打包下载全部 (.zip)', 'Download All (.zip)')
    exportAllBtn.addEventListener('click', () => {
      void handleDownloadAllZip()
    })
    footer.append(footerMeta, exportAllBtn)
    dialogEl.appendChild(footer)
  }

  const open = (): void => {
    if (destroyed || !host.isAvailable()) return
    mountDom()
    if (!overlayEl) return
    host.closeOtherModals?.()
    isOpenState = true
    pendingDeleteName = null
    feedback = null
    openModalDomOverlay(overlayEl)
    renderModal()
    void reloadRoster().then(() => {
      if (isOpenState && !destroyed) {
        renderModal()
      }
    })
  }

  const close = (): void => {
    if (!isOpenState && !overlayEl) return
    isOpenState = false
    pendingDeleteName = null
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
      void reloadRoster().then(() => {
        if (isOpenState && !destroyed) {
          renderModal()
        }
      })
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
    removeStyles(doc)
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
