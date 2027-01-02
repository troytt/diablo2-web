/**
 * Single-Player save hydration/persistence, save manager & editor modals,
 * play-recording export button, and local game entry controller.
 */

import {
  getLocalLobbyProvider,
  type LocalAreaLevelSource,
  type LocalDrlgBundleData,
} from '../../netproto/index.ts'
import {
  applyOnlineCharactersToFlowState,
  openPopupModal,
  resetHeroAvatarAnims,
  type BnetFlowState,
} from '../frontend/flow-state.ts'
import type { FrontendRenderer } from '../frontend/frontend-renderer.ts'
import { D2_LOGIC_TICK_MS } from '../loop/logic-clock.ts'
import type { MapService } from '../map/map-service.ts'
import { createMapServiceAreaLevelSource } from '../map/map-service-area-source.ts'
import { isOnlineSessionSnapshot } from '../plugin-host/api.ts'
import type { OnlineSession } from '../session/online-session.ts'
import { sanitizeD2sDownloadFilename } from '../session/single-player-d2s.ts'
import type { SettingsStore } from '../settings/settings-store.ts'
import type { Toolbar } from '../toolbar/toolbar.ts'
import { closeCharacterSkinManagerModal } from '../ui/character-skin-manager-modal.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type {
  SinglePlayerSaveEditorController,
  SinglePlayerSaveEditorHost,
} from '../ui/save-editor/save-editor-types.ts'
import type {
  SinglePlayerSaveModalController,
  SinglePlayerSaveModalHost,
  SinglePlayerSaveRosterEntry,
} from '../ui/single-player-save-modal.ts'
import type { PlayAppState, SinglePlayerController } from './app-types.ts'

const SINGLE_PLAYER_SAVES_STORAGE_KEY = 'd2_sp_saves_v1'
const TOOLBAR_SP_SAVES_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2.5h8.2L13.5 4.8V13.5H3z"/><path d="M5.2 2.5v3.6h5V2.5"/><path d="M5.2 13.5V9.2h5.6v4.3"/></svg>'

interface PrewarmableLocalLobby {
  prewarmWorker?: (() => void) | undefined
  disposePrewarmedWorker?: (() => void) | undefined
}

interface WorkerInitDispatchInfo {
  readonly act: 0 | 1 | 2 | 3 | 4
  readonly areaId: number
  readonly mapSeed: number
  readonly difficulty: 0 | 1 | 2
}

interface LocalEnterGameWithDrlgTarget {
  readonly charName: string
  readonly difficulty: 0 | 1 | 2
  readonly areaLevelSource: LocalAreaLevelSource
  readonly drlgBundleData?: LocalDrlgBundleData | undefined
  readonly onWorkerInitDispatched?: ((info: WorkerInitDispatchInfo) => void) | undefined
  readonly useWorker?: boolean | undefined
  readonly recordPlay?: boolean | undefined
}

function isSpWorkerDisabledByUrl(): boolean {
  const spWorkerParam =
    typeof window !== 'undefined' && window.location?.search
      ? new URLSearchParams(window.location.search).get('spWorker')?.trim().toLowerCase()
      : undefined
  return spWorkerParam === '0' || spWorkerParam === 'false'
}

function disposePrewarmedLobbyWorker(): void {
  const lobby = getLocalLobbyProvider() as PrewarmableLocalLobby | null
  lobby?.disposePrewarmedWorker?.()
}

/** `#2037`: a Single Player adapter that was started with play recording enabled. */
interface PlayRecordingExportSource {
  readonly tickCount: number
  readonly playRecorder: {
    exportBundle(options: { readonly frames: number; readonly createdAt?: string | undefined }): {
      readonly name: string
    }
  }
}

function isPlayRecordingExportSource(adapter: unknown): adapter is PlayRecordingExportSource {
  if (typeof adapter !== 'object' || adapter === null) return false
  const a = adapter as { playRecorder?: unknown; tickCount?: unknown }
  return (
    typeof a.tickCount === 'number' &&
    typeof a.playRecorder === 'object' &&
    a.playRecorder !== null &&
    typeof (a.playRecorder as { exportBundle?: unknown }).exportBundle === 'function'
  )
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return window.btoa(binary)
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = window.atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i) & 0xff
  }
  return out
}

export interface CreateSinglePlayerControllerDeps {
  readonly state: PlayAppState
  readonly isChildSlot: boolean
  readonly assertSinglePlayerAllowed: () => void
  readonly settingsStore: SettingsStore
  readonly session: OnlineSession
  readonly mapService: MapService
  readonly toolbar: Toolbar
  readonly hudManager: HudManager
  readonly flowState: BnetFlowState
  readonly frontendRenderer: FrontendRenderer
  readonly getInGameAssetsPromise: () => Promise<void>
  readonly preloadSelectedCharacterAssets: (st: BnetFlowState) => void
  readonly preloadActiveAreaAssets?: (() => void) | undefined
  readonly closeRegisteredPluginModals: () => void
  readonly closePluginMenu: () => void
  readonly closeAllModals: () => void
  readonly syncVisibility: () => void
}

export function createSinglePlayerController(
  deps: CreateSinglePlayerControllerDeps,
): SinglePlayerController {
  const {
    state,
    isChildSlot,
    assertSinglePlayerAllowed,
    settingsStore,
    session,
    mapService,
    toolbar,
    hudManager,
    flowState,
    frontendRenderer,
    getInGameAssetsPromise,
    preloadSelectedCharacterAssets,
    preloadActiveAreaAssets,
    closeRegisteredPluginModals,
    closePluginMenu,
    closeAllModals,
    syncVisibility,
  } = deps

  let singlePlayerSaveModalRef: SinglePlayerSaveModalController | null = null
  let singlePlayerSaveEditorModalRef: SinglePlayerSaveEditorController | null = null
  let loadedSaveModal: SinglePlayerSaveModalController | null = null
  let saveModalLoadPromise: Promise<SinglePlayerSaveModalController> | null = null
  let pendingSaveModalOpen = false
  let loadedSaveEditorModal: SinglePlayerSaveEditorController | null = null
  let saveEditorLoadPromise: Promise<SinglePlayerSaveEditorController> | null = null
  let pendingSaveEditorChar: string | null = null
  let modalsDestroyed = false

  let singlePlayerSavesHydrated = false
  const ensureSinglePlayerSavesHydrated = async (): Promise<void> => {
    if (singlePlayerSavesHydrated) return
    const lobby = getLocalLobbyProvider()
    if (!lobby || typeof lobby.importCharacterD2s !== 'function') return
    singlePlayerSavesHydrated = true
    try {
      const raw = window.localStorage?.getItem(SINGLE_PLAYER_SAVES_STORAGE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object') return
      for (const val of Object.values(parsed)) {
        if (typeof val === 'string' && val.length > 0) {
          try {
            await lobby.importCharacterD2s(base64ToUint8(val))
          } catch {
            // Ignore corrupted save entry
          }
        }
      }
    } catch {
      // Ignore localStorage read errors
    }
  }

  const persistSinglePlayerSavesToStorage = async (): Promise<{
    readonly ok: boolean
    readonly error?: string | undefined
  }> => {
    const lobby = getLocalLobbyProvider()
    if (!lobby || typeof lobby.exportCharacterD2s !== 'function') return { ok: true }
    try {
      const chars = await lobby.listCharacters()
      const out: Record<string, string> = {}
      for (const c of chars) {
        const bytes = await lobby.exportCharacterD2s(c.name)
        if (bytes instanceof Uint8Array && bytes.byteLength > 0) {
          out[c.name] = uint8ToBase64(bytes)
        }
      }
      window.localStorage?.setItem(SINGLE_PLAYER_SAVES_STORAGE_KEY, JSON.stringify(out))
      return { ok: true }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        error:
          settingsStore.get().lang === 'en'
            ? `Browser storage could not persist saves (${detail}); please download .d2s backup`
            : `浏览器本地存储写入失败（${detail}），请及时下载 .d2s 备份`,
      }
    }
  }

  const triggerBrowserFileDownload = (
    bytes: Uint8Array,
    filename: string,
    mimeType = 'application/octet-stream',
  ): void => {
    const blob = new Blob([new Uint8Array(bytes)], { type: mimeType })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => {
      URL.revokeObjectURL(url)
    }, 1000)
  }

  const isSinglePlayerSaveManagerAvailable = (): boolean => {
    if (!state.singlePlayerAllowed || isChildSlot) return false
    const snap = session.getSnapshot()
    if (isOnlineSessionSnapshot(snap) || snap.phase === 'replay') return false
    if (snap.isSinglePlayer === true) return true
    return (
      flowState.playMode === 'single' &&
      (flowState.stage === 'char_create' ||
        flowState.stage === 'char_select' ||
        flowState.stage === 'door_loading' ||
        flowState.stage === 'in_game' ||
        flowState.stage === 'end_game')
    )
  }

  const isSinglePlayerSaveEditorAvailable = (): boolean => {
    if (!state.singlePlayerAllowed || isChildSlot || state.inGameView) return false
    const snap = session.getSnapshot()
    if (isOnlineSessionSnapshot(snap) || snap.phase === 'replay' || snap.phase === 'ingame') {
      return false
    }
    return (
      flowState.playMode === 'single' &&
      (flowState.stage === 'char_select' || flowState.stage === 'char_create')
    )
  }

  const getActiveSinglePlayerCharName = (): string | null => {
    const snap = session.getSnapshot()
    if (snap.phase !== 'ingame' || !snap.isSinglePlayer) return null
    return (
      snap.selectedChar ||
      flowState.roster[flowState.selectedSlotIndex]?.name ||
      null
    )
  }

  const refreshSinglePlayerFrontendRoster = async (
    preserveSelectedName?: string,
  ): Promise<void> => {
    if (state.inGameView || flowState.playMode !== 'single') return
    const lobby = getLocalLobbyProvider()
    if (!lobby) return
    const chars = await lobby.listCharacters()
    applyOnlineCharactersToFlowState(flowState, chars, {
      stayOnCharSelect: chars.length > 0,
      ...(preserveSelectedName ? { preserveSelectedName } : {}),
    })
    flowState.onlineConnected = false
    preloadSelectedCharacterAssets(flowState)
    syncSinglePlayerSavesToolbarButton()
    frontendRenderer.render(performance.now())
  }

  let disposeSinglePlayerSavesToolbarButton: (() => void) | null = null
  const removeSinglePlayerSavesToolbarButton = (): void => {
    if (disposeSinglePlayerSavesToolbarButton !== null) {
      disposeSinglePlayerSavesToolbarButton()
      disposeSinglePlayerSavesToolbarButton = null
    }
  }
  const syncSinglePlayerSavesToolbarButton = (): void => {
    if (
      flowState.playMode !== 'single' ||
      (flowState.stage !== 'char_select' &&
        flowState.stage !== 'char_create' &&
        flowState.stage !== 'door_loading')
    ) {
      disposePrewarmedLobbyWorker()
    }
    if (!isSinglePlayerSaveEditorAvailable()) {
      singlePlayerSaveEditorModalRef?.close()
    }
    if (!isSinglePlayerSaveManagerAvailable()) {
      removeSinglePlayerSavesToolbarButton()
      singlePlayerSaveModalRef?.close()
      return
    }
    if (disposeSinglePlayerSavesToolbarButton !== null) return
    const handle = toolbar.addContribution({
      domId: 'd2-toolbar-sp-saves-btn',
      kind: 'button',
      iconSvg: TOOLBAR_SP_SAVES_ICON_SVG,
      label: { zh: '单机存档', en: 'SP Saves' },
      tooltip: {
        zh: '上传、下载与管理单机 .d2s 角色存档（支持局内实时导出）',
        en: 'Upload, download & manage Single-Player .d2s saves (with live in-game export)',
      },
      onClick: () => {
        singlePlayerSaveModalRef?.open()
      },
    })
    disposeSinglePlayerSavesToolbarButton = () => {
      handle.dispose()
    }
  }

  const listSinglePlayerSaveEntries = async (): Promise<readonly SinglePlayerSaveRosterEntry[]> => {
    if (!state.singlePlayerAllowed) return []
    await ensureSinglePlayerSavesHydrated()
    const lobby = getLocalLobbyProvider()
    if (!lobby) return []
    const chars = await lobby.listCharacters()
    const activeName = getActiveSinglePlayerCharName()
    const entries: SinglePlayerSaveRosterEntry[] = []
    for (const c of chars) {
      const bytes =
        typeof lobby.exportCharacterD2s === 'function'
          ? await lobby.exportCharacterD2s(c.name)
          : null
      const isActive =
        activeName !== null && activeName.toLowerCase() === c.name.toLowerCase()
      entries.push({
        name: c.name,
        classId: c.charClass,
        level: Math.max(1, Math.min(99, c.level || 1)),
        isExpansion: c.expansion,
        isHardcore: c.hardcore,
        isDead: c.dead,
        progression: c.progression ?? 0,
        activeDifficulty: c.difficulty,
        activeAct: Math.max(0, Math.min(4, c.act)) as 0 | 1 | 2 | 3 | 4,
        byteLength: bytes?.byteLength ?? 0,
        isActiveInGame: isActive,
      })
    }
    return entries
  }

  const saveModalHost: SinglePlayerSaveModalHost = {
    getLang: () => settingsStore.get().lang,
    isAvailable: isSinglePlayerSaveManagerAvailable,
    isInGame: () => {
      const snap = session.getSnapshot()
      return state.singlePlayerAllowed && snap.phase === 'ingame' && snap.isSinglePlayer === true
    },
    getActiveInGameCharName: getActiveSinglePlayerCharName,
    listSaves: listSinglePlayerSaveEntries,
    importSaveBytes: async (bytes) => {
      if (!isSinglePlayerSaveManagerAvailable()) {
        return { ok: false, error: 'Single Player save import is not available' }
      }
      await ensureSinglePlayerSavesHydrated()
      const lobby = getLocalLobbyProvider()
      if (!lobby || typeof lobby.importCharacterD2s !== 'function') {
        return { ok: false, error: 'Single Player local lobby provider is not registered' }
      }
      try {
        const res = await lobby.importCharacterD2s(bytes)
        const importedChar = 'character' in res ? res.character : undefined
        const persisted = await persistSinglePlayerSavesToStorage()
        await refreshSinglePlayerFrontendRoster(importedChar?.name)
        return {
          ok: true,
          charName: importedChar?.name,
          ...(persisted.ok ? {} : { storageWarning: persisted.error }),
        }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
    exportSaveBytes: async (charName) => {
      if (!isSinglePlayerSaveManagerAvailable()) return null
      await ensureSinglePlayerSavesHydrated()
      const lobby = getLocalLobbyProvider()
      if (!lobby || typeof lobby.exportCharacterD2s !== 'function') return null
      return await lobby.exportCharacterD2s(charName)
    },
    exportLiveInGameSaveBytes: async () => {
      if (!isSinglePlayerSaveManagerAvailable()) return null
      const snap = session.getSnapshot()
      if (snap.phase !== 'ingame' || !snap.isSinglePlayer) return null
      const bytes = await session.exportSinglePlayerD2sAsync()
      const name = getActiveSinglePlayerCharName() || 'Hero'
      const lobby = getLocalLobbyProvider()
      let storageWarning: string | undefined
      if (lobby && typeof lobby.importCharacterD2s === 'function') {
        try {
          await lobby.importCharacterD2s(bytes)
          const persisted = await persistSinglePlayerSavesToStorage()
          if (!persisted.ok) storageWarning = persisted.error
        } catch {
          // Best-effort sync to localStorage; still return authoritative live bytes
        }
      }
      return { name, bytes, ...(storageWarning ? { storageWarning } : {}) }
    },
    deleteSave: async (charName) => {
      if (!isSinglePlayerSaveManagerAvailable()) {
        return { ok: false, error: 'Single Player save delete is not available' }
      }
      const activeName = getActiveSinglePlayerCharName()
      if (activeName && activeName.toLowerCase() === charName.toLowerCase()) {
        return { ok: false, error: 'Cannot delete the active in-game character' }
      }
      await ensureSinglePlayerSavesHydrated()
      const lobby = getLocalLobbyProvider()
      if (!lobby) {
        return { ok: false, error: 'Single Player local lobby provider is not registered' }
      }
      try {
        await lobby.deleteCharacter(charName)
        const persisted = await persistSinglePlayerSavesToStorage()
        await refreshSinglePlayerFrontendRoster()
        return {
          ok: true,
          ...(persisted.ok ? {} : { storageWarning: persisted.error }),
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    enterCharacter: async (charName) => {
      if (state.inGameView || !isSinglePlayerSaveManagerAvailable()) return
      const lobby = getLocalLobbyProvider()
      if (!lobby) return
      await lobby.selectCharacter(charName)
      const idx = flowState.roster.findIndex(
        (c) => c.name.toLowerCase() === charName.toLowerCase(),
      )
      if (idx >= 0) flowState.selectedSlotIndex = idx
      preloadSelectedCharacterAssets(flowState)
      await startSinglePlayerGame(flowState, charName)
    },
    editSave: async (charName) => {
      if (!isSinglePlayerSaveEditorAvailable()) return
      await singlePlayerSaveEditorModalRef?.open(charName)
    },
    downloadFile: triggerBrowserFileDownload,
    closeOtherModals: () => {
      closeCharacterSkinManagerModal()
      singlePlayerSaveEditorModalRef?.close()
      closeRegisteredPluginModals()
      closePluginMenu()
      toolbar.closeModals()
    },
    onNotify: (msg, color) => {
      const lang = settingsStore.get().lang
      hudManager.toasts.push(
        {
          title: lang === 'en' ? msg.en : msg.zh,
          color,
        },
        performance.now(),
      )
    },
  }

  const ensureSaveModalLoaded = (): Promise<SinglePlayerSaveModalController> => {
    if (loadedSaveModal !== null) return Promise.resolve(loadedSaveModal)
    if (saveModalLoadPromise === null) {
      saveModalLoadPromise = import('../ui/single-player-save-modal.ts')
        .then((mod) => {
          const inst = mod.createSinglePlayerSaveModal(saveModalHost)
          if (modalsDestroyed) {
            inst.destroy()
          } else {
            loadedSaveModal = inst
          }
          return inst
        })
        .catch((err: unknown) => {
          saveModalLoadPromise = null
          pendingSaveModalOpen = false
          throw err
        })
    }
    return saveModalLoadPromise
  }

  const singlePlayerSaveModal: SinglePlayerSaveModalController = {
    open: () => {
      if (modalsDestroyed) return
      if (loadedSaveModal !== null) {
        loadedSaveModal.open()
        return
      }
      pendingSaveModalOpen = true
      void ensureSaveModalLoaded().then(
        (inst) => {
          if (pendingSaveModalOpen && !modalsDestroyed) {
            pendingSaveModalOpen = false
            inst.open()
          }
        },
        (err: unknown) => {
          console.error('[single-player] Failed to load save manager modal:', err)
        },
      )
    },
    close: () => {
      pendingSaveModalOpen = false
      loadedSaveModal?.close()
    },
    isOpen: () => loadedSaveModal?.isOpen() ?? false,
    refresh: () => {
      loadedSaveModal?.refresh()
    },
    getElement: () => loadedSaveModal?.getElement() ?? null,
    destroy: () => {
      pendingSaveModalOpen = false
      loadedSaveModal?.destroy()
      loadedSaveModal = null
    },
  }
  singlePlayerSaveModalRef = singlePlayerSaveModal

  const saveEditorModalHost: SinglePlayerSaveEditorHost = {
    getLang: () => settingsStore.get().lang,
    isAvailable: isSinglePlayerSaveEditorAvailable,
    loadSaveBytes: async (charName) => {
      if (!isSinglePlayerSaveEditorAvailable()) return null
      await ensureSinglePlayerSavesHydrated()
      const lobby = getLocalLobbyProvider()
      if (!lobby || typeof lobby.exportCharacterD2s !== 'function') return null
      return await lobby.exportCharacterD2s(charName)
    },
    saveEditedBytes: async (charName, bytes) => {
      if (!isSinglePlayerSaveEditorAvailable()) {
        return { ok: false, error: 'Single Player save editor is only available on Character Select' }
      }
      await ensureSinglePlayerSavesHydrated()
      const lobby = getLocalLobbyProvider()
      if (!lobby || typeof lobby.importCharacterD2s !== 'function') {
        return { ok: false, error: 'Single Player local lobby provider is not registered' }
      }
      try {
        await lobby.importCharacterD2s(bytes)
        const persisted = await persistSinglePlayerSavesToStorage()
        await refreshSinglePlayerFrontendRoster(charName)
        singlePlayerSaveModalRef?.refresh()
        return {
          ok: true,
          ...(persisted.ok ? {} : { storageWarning: persisted.error }),
        }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
    downloadFile: triggerBrowserFileDownload,
    closeOtherModals: () => {
      closeCharacterSkinManagerModal()
      singlePlayerSaveModalRef?.close()
      closeRegisteredPluginModals()
      closePluginMenu()
      toolbar.closeModals()
    },
    onNotify: (msg, color) => {
      const lang = settingsStore.get().lang
      hudManager.toasts.push(
        {
          title: lang === 'en' ? msg.en : msg.zh,
          color,
        },
        performance.now(),
      )
    },
  }

  const ensureSaveEditorModalLoaded = (): Promise<SinglePlayerSaveEditorController> => {
    if (loadedSaveEditorModal !== null) return Promise.resolve(loadedSaveEditorModal)
    if (saveEditorLoadPromise === null) {
      saveEditorLoadPromise = import('../ui/single-player-save-editor-modal.ts')
        .then((mod) => {
          const inst = mod.createSinglePlayerSaveEditorModal(saveEditorModalHost)
          if (modalsDestroyed) {
            inst.destroy()
          } else {
            loadedSaveEditorModal = inst
          }
          return inst
        })
        .catch((err: unknown) => {
          saveEditorLoadPromise = null
          pendingSaveEditorChar = null
          throw err
        })
    }
    return saveEditorLoadPromise
  }

  const singlePlayerSaveEditorModal: SinglePlayerSaveEditorController = {
    open: async (charName: string) => {
      if (modalsDestroyed) return
      if (loadedSaveEditorModal !== null) {
        await loadedSaveEditorModal.open(charName)
        return
      }
      pendingSaveEditorChar = charName
      const inst = await ensureSaveEditorModalLoaded()
      if (pendingSaveEditorChar === charName && !modalsDestroyed) {
        pendingSaveEditorChar = null
        await inst.open(charName)
      }
    },
    close: () => {
      pendingSaveEditorChar = null
      loadedSaveEditorModal?.close()
    },
    isOpen: () => loadedSaveEditorModal?.isOpen() ?? false,
    refresh: () => {
      loadedSaveEditorModal?.refresh()
    },
    getElement: () => loadedSaveEditorModal?.getElement() ?? null,
    destroy: () => {
      pendingSaveEditorChar = null
      loadedSaveEditorModal?.destroy()
      loadedSaveEditorModal = null
    },
  }
  singlePlayerSaveEditorModalRef = singlePlayerSaveEditorModal

  // `#2037` Single Player play recording: a toolbar export button exists only while a recorded game
  // (started with the `char_select` "record this game" option) is attached.
  let disposePlayRecordingExportButton: (() => void) | null = null
  const removePlayRecordingExportButton = (): void => {
    if (disposePlayRecordingExportButton !== null) {
      disposePlayRecordingExportButton()
      disposePlayRecordingExportButton = null
    }
  }
  const installPlayRecordingExportButton = (source: PlayRecordingExportSource): void => {
    removePlayRecordingExportButton()
    const handle = toolbar.addContribution({
      domId: 'd2-toolbar-play-recording-export-btn',
      kind: 'button',
      label: { zh: '导出录制', en: 'Export Recording' },
      tooltip: {
        zh: '导出本局实玩录制包（初始 .d2s + Oracle 场景 + .d2cap）',
        en: 'Export this game as a play recording bundle (initial .d2s + Oracle scenario + .d2cap)',
      },
      onClick: () => {
        const bundle = source.playRecorder.exportBundle({
          frames: source.tickCount,
          createdAt: new Date().toISOString(),
        })
        const blob = new Blob([JSON.stringify(bundle)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `${bundle.name}.d2play.json`
        document.body.appendChild(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(url)
      },
    })
    disposePlayRecordingExportButton = () => {
      handle.dispose()
    }
  }

  const startSinglePlayerGame = async (st: BnetFlowState, charName: string): Promise<void> => {
    assertSinglePlayerAllowed()
    closeAllModals()
    st.stage = 'door_loading'
    st.stageTicks = 0
    st.doorFrame = 0
    st.sceneReady = false
    st.createGameError = null
    st.lastError = null
    st.charCreateError = null
    st.popupModal = null
    st.popup = null
    st.statusText = ''
    frontendRenderer.render(performance.now())
    try {
      const lobby = getLocalLobbyProvider()
      if (!lobby) {
        throw new Error('Single Player local server provider is not registered')
      }
      await getInGameAssetsPromise()
      if (session.phase === 'ingame') {
        throw new Error('Single Player game requested while another game is still active')
      }
      const diffNum: 0 | 1 | 2 =
        st.difficulty === 'hell' ? 2 : st.difficulty === 'nightmare' ? 1 : 0
      const disableWorker = isSpWorkerDisabledByUrl()
      if (disableWorker || st.recordSinglePlayer === true) {
        disposePrewarmedLobbyWorker()
      }
      const rawAreaLevelSource = createMapServiceAreaLevelSource(mapService)
      const areaLevelSource: LocalAreaLevelSource = (request) => {
        // Server-host passes 1-based act (1..5), whereas MapService.loadAct and S2C 0x03 LoadAct use 0-based (0..4).
        const act = request.act >= 1 && request.act <= 5 ? request.act - 1 : request.act
        return rawAreaLevelSource({ ...request, act })
      }
      const drlgBundleData = mapService.isLoaded() ? mapService.getDrlgBundleData() : null
      const enterTarget: LocalEnterGameWithDrlgTarget = {
        charName,
        difficulty: diffNum,
        areaLevelSource,
        ...(drlgBundleData !== null
          ? {
              drlgBundleData,
              onWorkerInitDispatched: ({ act, areaId, mapSeed, difficulty }) => {
                if (!mapService.isLoaded()) return
                const sameAct =
                  mapService.getActiveAct() === act &&
                  mapService.getActiveSeed() === (mapSeed >>> 0) &&
                  mapService.getActiveDifficulty() === difficulty
                if (!sameAct || mapService.getLoadedLevelView(areaId) === undefined) {
                  mapService.loadAct({ act, seed: mapSeed, difficulty, areaId })
                }
                preloadActiveAreaAssets?.()
              },
            }
          : {}),
        ...(disableWorker ? { useWorker: false } : {}),
        ...(st.recordSinglePlayer === true ? { recordPlay: true } : {}),
      }
      const adapter = await lobby.enterGame(enterTarget)
      const writeCharacterProgression = lobby.writeCharacterProgression?.bind(lobby)
      if (!writeCharacterProgression) {
        if (typeof adapter.close === 'function') await adapter.close()
        else adapter.leave()
        throw new Error('Single Player local server provider cannot persist character progression')
      }
      const characters = await lobby.listCharacters()
      const selected = characters.find((c) => c.name.toLowerCase() === charName.toLowerCase())
      if (!selected) {
        if (typeof adapter.close === 'function') await adapter.close()
        else adapter.leave()
        throw new Error(`Single Player character "${charName}" is not in the local character list`)
      }
      // Same in-game lifecycle as Battle.net: the session owns the game-init reset, the 25 Hz adapter
      // tick (`OnlineSession.tick`), game completion and the intentional leave.
      if (!st.gameName.trim()) {
        st.gameName = `${selected.name}1`
      }
      session.attachGameServer(adapter, {
        localCharacter: {
          characters,
          selectedName: selected.name,
          writeProgression: writeCharacterProgression,
        },
      })
      session.tick(D2_LOGIC_TICK_MS, performance.now())
      if (isPlayRecordingExportSource(adapter)) {
        installPlayRecordingExportButton(adapter)
      }
      await persistSinglePlayerSavesToStorage()
      st.sceneReady = true
      st.stage = 'in_game'
      st.stageTicks = 0
      st.tickAccumulatorMs = 0
      st.lastFrameTimeMs = null
      state.inGameView = true
      syncSinglePlayerSavesToolbarButton()
      syncVisibility()
    } catch (err) {
      disposePrewarmedLobbyWorker()
      const friendlyMsg = err instanceof Error ? err.message : String(err)
      session.audioRuntime.playOptionsMusic()
      st.stage = 'char_select'
      st.stageTicks = 0
      st.doorFrame = 0
      st.sceneReady = false
      st.tickAccumulatorMs = 0
      st.lastFrameTimeMs = null
      resetHeroAvatarAnims(st)
      st.lastError = friendlyMsg
      openPopupModal(st, friendlyMsg, 'char_select')
      syncVisibility()
      frontendRenderer.render(performance.now())
    }
  }

  const handleSinglePlayerEntry = async (st: BnetFlowState): Promise<void> => {
    assertSinglePlayerAllowed()
    st.playMode = 'single'
    st.onlineConnected = false
    st.lastError = null
    st.loginError = null
    st.charCreateError = null
    st.statusText = ''
    toolbar.setConnectionState({ phase: 'disconnected', rttMs: null })
    // Pre-warm the worker launcher chunk and a standby worker while browsing SP roster.
    const lobby = getLocalLobbyProvider()
    if (lobby && !isSpWorkerDisabledByUrl()) {
      ;(lobby as PrewarmableLocalLobby).prewarmWorker?.()
    }
    if (lobby) {
      await ensureSinglePlayerSavesHydrated()
      const chars = await lobby.listCharacters()
      applyOnlineCharactersToFlowState(st, chars)
      st.onlineConnected = false
      preloadSelectedCharacterAssets(st)
    }
    syncSinglePlayerSavesToolbarButton()
    frontendRenderer.render(performance.now())
  }

  const handleExportSinglePlayerCharacter = async (
    st: BnetFlowState,
    charName: string,
  ): Promise<void> => {
    assertSinglePlayerAllowed()
    await ensureSinglePlayerSavesHydrated()
    const lobby = getLocalLobbyProvider()
    if (!lobby || typeof lobby.exportCharacterD2s !== 'function') return
    try {
      const bytes = await lobby.exportCharacterD2s(charName)
      if (!bytes || bytes.byteLength === 0) {
        const msg =
          settingsStore.get().lang === 'en'
            ? `Save file for "${charName}" was not found.`
            : `未找到角色「${charName}」的存档数据。`
        openPopupModal(st, msg, 'char_select')
        frontendRenderer.render(performance.now())
        return
      }
      triggerBrowserFileDownload(bytes, sanitizeD2sDownloadFilename(charName))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      openPopupModal(st, msg, 'char_select')
      frontendRenderer.render(performance.now())
    }
  }

  return {
    singlePlayerSaveModal,
    singlePlayerSaveEditorModal,
    ensureSinglePlayerSavesHydrated,
    persistSinglePlayerSavesToStorage,
    syncSinglePlayerSavesToolbarButton,
    removeSinglePlayerSavesToolbarButton,
    removePlayRecordingExportButton,
    startSinglePlayerGame,
    handleSinglePlayerEntry,
    handleExportSinglePlayerCharacter,
    openSaveManager: () => {
      singlePlayerSaveModal.open()
    },
    openSaveEditor: (charName: string) => {
      void singlePlayerSaveEditorModal.open(charName)
    },
    refreshModals: () => {
      singlePlayerSaveModal.refresh()
      singlePlayerSaveEditorModal.refresh()
    },
    closeModals: () => {
      singlePlayerSaveModal.close()
      singlePlayerSaveEditorModal.close()
    },
    destroy: () => {
      modalsDestroyed = true
      disposePrewarmedLobbyWorker()
      removeSinglePlayerSavesToolbarButton()
      singlePlayerSaveModal.destroy()
      singlePlayerSaveEditorModal.destroy()
    },
  }
}
