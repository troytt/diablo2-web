import type { CharClassId } from '../../../netproto/index.ts'
import type { GameLang } from '../../i18n/lang.ts'
import type { BilingualMessage } from '../../session/single-player-d2s.ts'
import type { DifficultyIndex } from '../../session/single-player-d2s-editor.ts'

export const SP_SAVE_EDITOR_OVERLAY_ID = 'd2-sp-save-editor-overlay'
export const SP_SAVE_EDITOR_STYLE_ID = 'd2-sp-save-editor-style'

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

export type EditorTabId = 'attrs' | 'skills' | 'waypoints' | 'quests'

interface SaveEditorFeedback {
  readonly kind: 'ok' | 'err'
  readonly text: string
}

export interface SaveEditorTabState {
  dirty: boolean
  activeSkillTab: 0 | 1 | 2
  activeWaypointDiff: DifficultyIndex
  activeQuestDiff: DifficultyIndex
  autoRecalcVitals: boolean
  showRawQuestHex: boolean
  feedback: SaveEditorFeedback | null
}

export interface SaveEditorTabContext {
  readonly doc: Document
  readonly state: SaveEditorTabState
  readonly t: (zh: string, en: string) => string
  readonly pick: (m: BilingualMessage) => string
  readonly markDirty: () => void
  readonly renderModal: () => void
}

export const CLASS_LABELS: Readonly<Record<CharClassId, BilingualMessage>> = {
  0: { zh: '亚马逊', en: 'Amazon' },
  1: { zh: '法师', en: 'Sorceress' },
  2: { zh: '死灵法师', en: 'Necromancer' },
  3: { zh: '圣骑士', en: 'Paladin' },
  4: { zh: '野蛮人', en: 'Barbarian' },
  5: { zh: '德鲁伊', en: 'Druid' },
  6: { zh: '刺客', en: 'Assassin' },
}
