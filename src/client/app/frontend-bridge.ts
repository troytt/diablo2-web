/**
 * Frontend-to-session bridge: in-game chat IME sink, lobby/victory/disconnect
 * transitions, join-game list refresh & probing, and OnlineSession event wiring.
 */

import { CHAT_INPUT_MAX_CHARS, sanitizePrintableText113c } from '../../common/chat/chat-113c.ts'
import { getLocalLobbyProvider } from '../../netproto/index.ts'
import {
  appendIncomingLobbyChatMessage,
  applyOnlineCharactersToFlowState,
  applyRealmGamesToFlowState,
  getCharacterMaxDifficulty,
  getRecentRealmGameNames,
  isRealmGameInfoOpen,
  isRealmGameStatusCompatibleWithCharacter,
  JOIN_GAME_LIST_REFRESH_INTERVAL_MS,
  recordRecentRealmGameName,
  removeRecentRealmGameName,
  resetHeroAvatarAnims,
  resetLobbyGameFormState,
  returnToLoginAfterSessionLoss,
  type BnetFlowState,
  type LobbyJoinGameInfo,
} from '../frontend/flow-state.ts'
import type { FrontendImeSink } from '../frontend/frontend-ime-sink.ts'
import type { FrontendRenderer } from '../frontend/frontend-renderer.ts'
import type { GameCompletion113c } from '../session/game-completion-113c.ts'
import {
  SessionLostError,
  type GameDisconnectErrorEvent,
  type OnlineSession,
} from '../session/online-session.ts'
import type { SettingsStore } from '../settings/settings-store.ts'
import type { Toolbar } from '../toolbar/toolbar.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import { loadWeatherAssetsSafe } from '../weather/weather-assets.ts'
import type {
  FrontendBridge,
  InGameChatInputHandle,
  PlayAppAssetPreloader,
  PlayAppState,
  SinglePlayerController,
} from './app-types.ts'
import { createFrontendAsyncHandlers } from './frontend-async-handlers.ts'

export interface CreateInGameChatInputDeps {
  readonly slotId: number
  readonly stageEl: HTMLElement
  readonly getHudManager: () => HudManager
  readonly getSession: () => OnlineSession | null
}

export function createInGameChatInput(deps: CreateInGameChatInputDeps): InGameChatInputHandle {
  const { slotId, stageEl } = deps
  // In-game chat input keyboard/IME sink (`D2Client.dll` `0x6fb20140` `CHAT_DrawChatInputBox` + `0x6fb1ef20` `CHAT_DrawCursor`
  // renders the authentic translucent box, wrapped `font16` text, and blinking `_` cursor directly on `hudCanvas`).
  const chatInputEl = document.createElement('input')
  chatInputEl.className = 'd2-ingame-chat-input'
  chatInputEl.id =
    slotId === 1 ? 'd2-ingame-chat-input' : `d2-ingame-chat-input-slot-${String(slotId)}`
  chatInputEl.type = 'text'
  chatInputEl.maxLength = CHAT_INPUT_MAX_CHARS
  chatInputEl.placeholder = ''
  chatInputEl.dataset.d2Synced = '1'
  chatInputEl.hidden = true
  chatInputEl.style.cssText =
    'position:absolute;left:127px;bottom:56px;width:1px;height:1px;opacity:0;pointer-events:none;border:none;padding:0;margin:0;outline:none;z-index:-1;'
  stageEl.appendChild(chatInputEl)

  const syncChatInputToHud = (): void => {
    deps.getHudManager().chatInputOpen = !chatInputEl.hidden
    deps.getHudManager().chatInputText = chatInputEl.value
    deps.getHudManager().syncPublishedState()
  }

  const toggleInGameChatInput = (): void => {
    if (!chatInputEl.hidden) {
      const msg = chatInputEl.value
      chatInputEl.value = ''
      chatInputEl.hidden = true
      syncChatInputToHud()
      chatInputEl.blur()
      const session = deps.getSession()
      if (msg.trim().length > 0 && session) {
        session.submitChatInput(msg)
      }
    } else {
      if (!deps.getHudManager().requestOpenChatInput113c()) return
      chatInputEl.placeholder = ''
      chatInputEl.hidden = false
      chatInputEl.value = ''
      syncChatInputToHud()
      const session = deps.getSession()
      if (session) {
        session.commandMapper.resetModifiers()
        session.chatInputHistoryIndex = session.chatInputHistory.length
      }
      chatInputEl.focus()
    }
  }

  chatInputEl.enterKeyHint = 'send'
  chatInputEl.autocomplete = 'off'

  chatInputEl.addEventListener('input', () => {
    const sanitized = sanitizePrintableText113c(chatInputEl.value)
    if (sanitized !== chatInputEl.value) {
      chatInputEl.value = sanitized
    }
    syncChatInputToHud()
  })

  chatInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      toggleInGameChatInput()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      chatInputEl.value = ''
      chatInputEl.hidden = true
      syncChatInputToHud()
      chatInputEl.blur()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const session = deps.getSession()
      if (session) {
        chatInputEl.value = session.navigateChatInputHistory('up')
        syncChatInputToHud()
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      const session = deps.getSession()
      if (session) {
        chatInputEl.value = session.navigateChatInputHistory('down')
        syncChatInputToHud()
      }
    }
  })

  const close = (): void => {
    if (!chatInputEl.hidden) {
      chatInputEl.value = ''
      chatInputEl.hidden = true
      syncChatInputToHud()
      chatInputEl.blur()
    }
  }

  return {
    element: chatInputEl,
    syncToHud: syncChatInputToHud,
    toggle: toggleInGameChatInput,
    close,
    remove: () => chatInputEl.remove(),
  }
}

export interface CreateFrontendBridgeDeps {
  readonly state: PlayAppState
  readonly bnetShell: HTMLElement
  readonly viewCanvas: HTMLCanvasElement
  readonly hudCanvas: HTMLCanvasElement
  readonly disconnectBanner: HTMLElement | null
  readonly settingsStore: SettingsStore
  readonly toolbar: Toolbar
  readonly session: OnlineSession
  readonly flowState: BnetFlowState
  readonly frontendRenderer: FrontendRenderer
  readonly frontendImeSink: FrontendImeSink
  readonly assetPreloader: PlayAppAssetPreloader
  readonly singlePlayer: SinglePlayerController
  readonly assertSinglePlayerAllowed: () => void
  readonly closeAllModals: () => void
  readonly bootDisposers: (() => void)[]
}

const BACKGROUND_AUDIO_PREFETCH_DELAY_MS = 1500

export function createFrontendBridge(deps: CreateFrontendBridgeDeps): FrontendBridge {
  const {
    state,
    bnetShell,
    viewCanvas,
    hudCanvas,
    disconnectBanner,
    settingsStore,
    toolbar,
    session,
    flowState,
    frontendRenderer,
    frontendImeSink,
    assetPreloader,
    singlePlayer,
    assertSinglePlayerAllowed,
    closeAllModals,
    bootDisposers,
  } = deps

  let backgroundAudioPrefetchTimer: ReturnType<typeof setTimeout> | null = null
  const clearBackgroundAudioPrefetchTimer = (): void => {
    if (backgroundAudioPrefetchTimer !== null) {
      clearTimeout(backgroundAudioPrefetchTimer)
      backgroundAudioPrefetchTimer = null
    }
  }
  bootDisposers.push(clearBackgroundAudioPrefetchTimer)


  const syncVisibility = (): void => {
    bnetShell.style.display = state.inGameView ? 'none' : 'flex'
    if (viewCanvas.style) {
      viewCanvas.style.visibility = state.inGameView ? 'visible' : 'hidden'
    }
    if (hudCanvas.style) {
      hudCanvas.style.visibility = state.inGameView ? 'visible' : 'hidden'
    }
    if (state.inGameView) {
      frontendImeSink.syncFromActiveInput(null, false)
    }
    if (disconnectBanner) {
      const showDomBanner =
        Boolean(session.disconnectReason) &&
        (session.phase === 'disconnected' || session.phase === 'error') &&
        !frontendRenderer.ready &&
        flowState.popupModal === null
      if (showDomBanner && session.disconnectReason) {
        disconnectBanner.textContent = session.disconnectReason
        disconnectBanner.hidden = false
      } else {
        disconnectBanner.hidden = true
      }
    }
  }

  const returnToLobby = (): void => {
    clearBackgroundAudioPrefetchTimer()
    closeAllModals()
    singlePlayer.removePlayRecordingExportButton()
    // Normally reached after the session already left the game (phase `idle`/`lobby`); a Single Player
    // game still attached must finish `leaveGame()` (which writes the updated `.d2s` save) before
    // `singlePlayer.persistSinglePlayerSavesToStorage()` and `lobby.listCharacters()` reload `flowState.roster`.
    const leaveLocalGame = flowState.playMode === 'single' && session.phase === 'ingame'
    const selectedName = flowState.roster[flowState.selectedSlotIndex]?.name
    state.inGameView = false
    session.commandMapper.resetModifiers()
    assetPreloader.resetOwnHeroArtKicked()
    assetPreloader.releaseInGameSceneCaches()
    flowState.sceneReady = false
    flowState.disconnectError = null
    session.hudManager.setCursorLayerActive(false)
    if (flowState.playMode === 'single') {
      flowState.lastError = null
      flowState.popupModal = null
      const lobby = getLocalLobbyProvider()
      void (async () => {
        if (leaveLocalGame) {
          await session.leaveGame()
        }
        await singlePlayer.persistSinglePlayerSavesToStorage()
        if (lobby) {
          const chars = await lobby.listCharacters()
          applyOnlineCharactersToFlowState(flowState, chars, {
            stayOnCharSelect: true,
            preserveSelectedName: selectedName,
          })
          flowState.onlineConnected = false
          frontendRenderer.render(performance.now())
        }
      })()
      flowState.stage = 'char_select'
      flowState.activeInput = null
      toolbar.setConnectionState({ phase: 'disconnected', rttMs: null })
    } else {
      const prevGameName = flowState.gameName.trim()
      if (prevGameName) {
        recordRecentRealmGameName(prevGameName, session.loginHost)
      }
      flowState.stage = 'bnet_lobby'
      flowState.lobbySubPanel = 'create'
      resetLobbyGameFormState(flowState)
      flowState.activeInput = 'gameName'
      toolbar.setConnectionState({ phase: 'mcp', rttMs: session.pingMs })
    }
    flowState.stageTicks = 0
    flowState.doorFrame = 0
    flowState.tickAccumulatorMs = 0
    flowState.lastFrameTimeMs = null
    resetHeroAvatarAnims(flowState)
    singlePlayer.syncSinglePlayerSavesToolbarButton()
    session.audioRuntime.playTitleMusic()
    syncVisibility()
    frontendRenderer.render(performance.now())
  }

  /** D2Client victory screen `0x6faf3a70` after S2C `0x61 07`; dismissing it continues to the lobby. */
  const showVictoryScreen = (completion: GameCompletion113c): void => {
    clearBackgroundAudioPrefetchTimer()
    const selectedChar = flowState.roster[flowState.selectedSlotIndex]
    if (selectedChar) {
      const actsPerDiff = selectedChar.isExpansion ? 5 : 4
      const completedProg = Math.max(
        selectedChar.progression ?? 0,
        completion.newProgression,
        (session.world.difficulty + 1) * actsPerDiff,
      )
      selectedChar.progression = completedProg
      selectedChar.maxDifficulty = getCharacterMaxDifficulty({
        isExpansion: selectedChar.isExpansion,
        progression: completedProg,
      })
    }
    state.inGameView = false
    session.commandMapper.resetModifiers()
    assetPreloader.resetOwnHeroArtKicked()
    assetPreloader.releaseInGameSceneCaches()
    flowState.sceneReady = false
    session.hudManager.setCursorLayerActive(false)
    flowState.stage = 'end_game'
    flowState.disconnectError = null
    flowState.endGame = {
      nameLine: completion.nameLine,
      titleLine: completion.titleLine,
      expansion: completion.expansion,
      pressed: false,
    }
    flowState.stageTicks = 0
    flowState.tickAccumulatorMs = 0
    flowState.lastFrameTimeMs = null
    if (flowState.playMode === 'single') {
      void singlePlayer.persistSinglePlayerSavesToStorage()
      toolbar.setConnectionState({ phase: 'disconnected', rttMs: null })
    } else {
      toolbar.setConnectionState({ phase: 'mcp', rttMs: session.pingMs })
    }
    syncVisibility()
    frontendRenderer.render(performance.now())
  }
  frontendRenderer.onEndGameDone = () => {
    returnToLobby()
  }

  /** `D2Client.dll 0x6FAF3420` / `0x6FAF3A40`: 600-frame black-screen disconnect message before lobby. */
  const showDisconnectErrorScreen = (ev: GameDisconnectErrorEvent): void => {
    clearBackgroundAudioPrefetchTimer()
    closeAllModals()
    singlePlayer.removePlayRecordingExportButton()
    state.inGameView = false
    assetPreloader.resetOwnHeroArtKicked()
    assetPreloader.releaseInGameSceneCaches()
    flowState.sceneReady = false
    flowState.popupModal = null
    flowState.popup = null
    flowState.activeInput = null
    session.hudManager.setCursorLayerActive(false)
    flowState.stage = 'disconnect_error'
    flowState.disconnectError = {
      errorCode: ev.errorCode,
      stringId: ev.stringId,
      message: ev.message,
      remainingFrames: ev.remainingFrames,
      returnTarget: ev.returnToLobby
        ? flowState.playMode === 'single'
          ? 'char_select'
          : 'lobby'
        : 'login',
    }
    flowState.stageTicks = 0
    flowState.tickAccumulatorMs = 0
    flowState.lastFrameTimeMs = null
    if (ev.returnToLobby && flowState.playMode !== 'single') {
      toolbar.setConnectionState({ phase: 'mcp', rttMs: session.pingMs })
    }
    syncVisibility()
    frontendRenderer.render(performance.now())
  }

  frontendRenderer.onDisconnectErrorDone = (_state, finished) => {
    session.clearDisconnectError()
    if (finished.returnTarget === 'login') {
      returnToLoginAfterSessionLoss(flowState, finished.message)
      syncVisibility()
      frontendRenderer.render(performance.now())
      return
    }
    returnToLobby()
  }

  let bnetConnectPending = false
  let joinListRefreshSeq = 0
  let joinListRefreshInFlight = false
  let lastJoinListRefreshMs: number | null = null

  const fetchJoinGameDetails = async (st: BnetFlowState, gameName: string): Promise<void> => {
    try {
      const info = await session.getGameInfo(gameName)
      if (isRealmGameInfoOpen(info)) {
        recordRecentRealmGameName(gameName, session.loginHost)
      } else {
        removeRecentRealmGameName(gameName, session.loginHost)
      }
      if (
        (st.selectedGameName === gameName || st.gameName.trim() === gameName) &&
        st.lobbySubPanel === 'join'
      ) {
        st.selectedGameInfo = info
      }
    } catch (err) {
      if (err instanceof SessionLostError) return
    }
    frontendRenderer.render(performance.now())
  }

  const refreshJoinGameList = async (st: BnetFlowState, nowMs = performance.now()): Promise<void> => {
    const seq = ++joinListRefreshSeq
    joinListRefreshInFlight = true
    lastJoinListRefreshMs = nowMs
    let infoFetchedInThisPass: string | null = null
    const selectedChar = st.roster[st.selectedSlotIndex]
    const flags = selectedChar?.isHardcore ? 0x800 : 0
    try {
      const games = await session.listGames('', {
        flags,
        onGame: (_game, partialGames) => {
          if (seq !== joinListRefreshSeq || st.stage !== 'bnet_lobby' || st.lobbySubPanel !== 'join') {
            return
          }
          const res = applyRealmGamesToFlowState(st, partialGames, { finalized: false })
          frontendRenderer.render(performance.now())
          if (
            res.shouldFetchGameInfo &&
            res.selectedGameName &&
            infoFetchedInThisPass !== res.selectedGameName
          ) {
            infoFetchedInThisPass = res.selectedGameName
            void fetchJoinGameDetails(st, res.selectedGameName)
          }
        },
      })
      if (seq !== joinListRefreshSeq || st.stage !== 'bnet_lobby' || st.lobbySubPanel !== 'join') {
        return
      }
      for (const g of games) {
        if (g.name) {
          recordRecentRealmGameName(g.name, session.loginHost)
        }
      }

      // Probe known/recent candidate room names (e.g. rooms created or encountered in this browser
      // that PvPGN d2cs_gamelist_cb omits from MCP_GAMELIST when playerCount === 0 or passworded)
      const listedLower = new Set(games.map((g) => g.name.toLowerCase()))
      const candidateNames: string[] = []
      const addCandidate = (rawName: string) => {
        const trimmed = rawName.trim()
        if (!trimmed) return
        const lower = trimmed.toLowerCase()
        if (listedLower.has(lower)) return
        if (candidateNames.some((c) => c.toLowerCase() === lower)) return
        candidateNames.push(trimmed)
      }
      addCandidate(st.gameName)
      addCandidate(st.selectedGameName)
      for (const recentName of getRecentRealmGameNames(session.loginHost)) {
        if (candidateNames.length >= 4) break
        addCandidate(recentName)
      }
      for (const prev of st.realmGames) {
        if (candidateNames.length >= 4) break
        addCandidate(prev.name)
      }

      if (games.length > 0 && candidateNames.length > 0) {
        applyRealmGamesToFlowState(st, games, { finalized: false })
        frontendRenderer.render(performance.now())
      }

      const probedGames: {
        readonly index: number
        readonly name: string
        readonly description: string
        readonly playerCount: number
        readonly status: number
      }[] = []
      const probedInfoByLower = new Map<string, LobbyJoinGameInfo>()

      if (candidateNames.length > 0) {
        const probedResults = await Promise.all(
          candidateNames.map(async (candidate) => {
            try {
              const info = await session.getGameInfo(candidate)
              return { candidate, info }
            } catch (err) {
              if (err instanceof SessionLostError) throw err
              return { candidate, info: null }
            }
          }),
        )
        if (seq !== joinListRefreshSeq || st.stage !== 'bnet_lobby' || st.lobbySubPanel !== 'join') {
          return
        }
        for (const { candidate, info } of probedResults) {
          if (info && isRealmGameInfoOpen(info)) {
            recordRecentRealmGameName(candidate, session.loginHost)
            if (isRealmGameStatusCompatibleWithCharacter(info.status, selectedChar)) {
              const resolvedName = info.name || candidate
              probedGames.push({
                index: 0,
                name: resolvedName,
                description: info.description ?? '',
                playerCount: info.players.length,
                status: info.status,
              })
              probedInfoByLower.set(resolvedName.toLowerCase(), info)
            }
          } else if (info) {
            removeRecentRealmGameName(candidate, session.loginHost)
          }
        }
      }

      lastJoinListRefreshMs = performance.now()
      const mergedGames = probedGames.length > 0 ? [...games, ...probedGames] : games
      const res = applyRealmGamesToFlowState(st, mergedGames, { finalized: true })
      const preloadedInfo = res.selectedGameName
        ? probedInfoByLower.get(res.selectedGameName.toLowerCase())
        : undefined
      if (preloadedInfo) {
        st.selectedGameInfo = preloadedInfo
        infoFetchedInThisPass = res.selectedGameName
      }
      frontendRenderer.render(performance.now())
      if (
        res.shouldFetchGameInfo &&
        res.selectedGameName &&
        infoFetchedInThisPass !== res.selectedGameName
      ) {
        infoFetchedInThisPass = res.selectedGameName
        await fetchJoinGameDetails(st, res.selectedGameName)
      }
    } catch (err) {
      if (err instanceof SessionLostError) return
    } finally {
      if (seq === joinListRefreshSeq) {
        joinListRefreshInFlight = false
      }
    }
    frontendRenderer.render(performance.now())
  }

  const baseAsyncHandlers = createFrontendAsyncHandlers({
    state,
    settingsStore,
    toolbar,
    session,
    frontendRenderer,
    assetPreloader,
    singlePlayer,
    assertSinglePlayerAllowed,
    closeAllModals,
    syncVisibility,
    setBnetConnectPending: (pending) => {
      bnetConnectPending = pending
    },
    refreshJoinGameList,
    fetchJoinGameDetails,
  })
  frontendRenderer.setAsyncHandlers(baseAsyncHandlers)

  // Subscribe to OnlineSession state changes & disconnects
  session.onStateChange(async (snap) => {
    if (snap.phase === 'ingame' || snap.phase === 'replay') {
      await assetPreloader.getInGameAssetsPromise()
      if (session.weather.assets === null) {
        // Attempt background recovery once if initial boot fetch encountered a transient network glitch
        void loadWeatherAssetsSafe().then((recovered) => {
          if (recovered !== null && session.weather.assets === null) {
            session.weather.setAssets(recovered)
          }
        })
      }
      if (session.phase !== 'ingame' && session.phase !== 'replay') return
      closeAllModals()
      clearBackgroundAudioPrefetchTimer()
      backgroundAudioPrefetchTimer = setTimeout(() => {
        backgroundAudioPrefetchTimer = null
        if (state.inGameView && (session.phase === 'ingame' || session.phase === 'replay')) {
          session.audioRuntime.prefetchBackground()
        }
      }, BACKGROUND_AUDIO_PREFETCH_DELAY_MS)
      state.inGameView = true
      flowState.sceneReady = true
      flowState.stage = 'in_game'
      flowState.stageTicks = 0
      flowState.tickAccumulatorMs = 0
      flowState.lastFrameTimeMs = null
      toolbar.setConnectionState({ phase: flowState.playMode === 'single' ? 'local' : 'd2gs', rttMs: snap.pingMs })
    } else if (
      snap.phase === 'lobby' ||
      (snap.phase === 'idle' && flowState.playMode === 'single')
    ) {
      if (flowState.stage === 'disconnect_error') {
        return
      }
      if (state.inGameView || flowState.stage === 'in_game') {
        const completion = session.takeGameCompletion()
        if (completion?.showVictoryScreen) {
          showVictoryScreen(completion)
          return
        }
        returnToLobby()
        return
      }
      if (flowState.playMode !== 'single') {
        toolbar.setConnectionState({ phase: 'mcp', rttMs: snap.pingMs })
      }
    } else if (snap.phase === 'connecting') {
      toolbar.setConnectionState({ phase: 'connecting', rttMs: null })
    } else if (snap.phase === 'disconnected' || snap.phase === 'error') {
      clearBackgroundAudioPrefetchTimer()
      toolbar.setConnectionState({
        phase: snap.disconnectReason ? 'error' : 'disconnected',
        rttMs: null,
        diagnosticKind: snap.disconnectReason ? 'custom' : 'none',
        diagnosticMessage: snap.disconnectReason ?? undefined,
      })
    }
    singlePlayer.syncSinglePlayerSavesToolbarButton()
    syncVisibility()
  })

  session.onChatMessage((entry) => {
    if (
      !appendIncomingLobbyChatMessage(flowState, entry, {
        inGameView: state.inGameView,
        sessionPhase: session.phase,
      })
    ) {
      return
    }
    frontendRenderer.render(performance.now())
  })

  session.onGameDisconnectError((ev) => {
    if (ev.returnToLobby) {
      showDisconnectErrorScreen(ev)
    }
  })

  session.onSessionLost((ev) => {
    // Single handler for BNCS/MCP/D2GS loss on every screen: the session already disposed all
    // connections; show the login screen with the reason (no automatic reconnect).
    clearBackgroundAudioPrefetchTimer()
    closeAllModals()
    state.inGameView = false
    assetPreloader.resetOwnHeroArtKicked()
    assetPreloader.releaseInGameSceneCaches()
    session.hudManager.setCursorLayerActive(false)
    session.audioRuntime.playTitleMusic()
    returnToLoginAfterSessionLoss(flowState, ev.reason)
    toolbar.setConnectionState({
      phase: 'error',
      rttMs: null,
      diagnosticKind: 'custom',
      diagnosticMessage: ev.reason,
    })
    syncVisibility()
    frontendRenderer.render(performance.now())
  })

  const enableSinglePlayerHandlers = (): void => {
    frontendRenderer.setAsyncHandlers({
      ...baseAsyncHandlers,
      onSinglePlayer: singlePlayer.handleSinglePlayerEntry,
      onOpenSinglePlayerSaveManager: () => {
        singlePlayer.openSaveManager()
      },
      onExportSinglePlayerCharacter: singlePlayer.handleExportSinglePlayerCharacter,
      onEditSinglePlayerCharacter: (_st, charName) => {
        singlePlayer.openSaveEditor(charName)
      },
    })
  }

  const consumePendingBnetConnect = (): void => {
    if (bnetConnectPending && flowState.stage === 'bnet_connecting' && flowState.stageTicks >= 1) {
      bnetConnectPending = false
      ;(flowState as { bnetConnectStage?: number }).bnetConnectStage = 3
      flowState.statusText = ''
      flowState.stage = 'bnet_login'
      flowState.stageTicks = 0
      flowState.activeInput =
        flowState.accountName.trim().length > 0 ? 'accountPassword' : 'accountName'
    }
  }

  const maybeRefreshJoinGameList = (nowMs: number): void => {
    if (flowState.stage === 'bnet_lobby' && flowState.lobbySubPanel === 'join') {
      if (
        !joinListRefreshInFlight &&
        (lastJoinListRefreshMs === null ||
          nowMs - lastJoinListRefreshMs >= JOIN_GAME_LIST_REFRESH_INTERVAL_MS)
      ) {
        lastJoinListRefreshMs = nowMs
        void refreshJoinGameList(flowState, nowMs)
      }
    } else {
      lastJoinListRefreshMs = null
    }
  }

  return {
    syncVisibility,
    returnToLobby,
    enableSinglePlayerHandlers,
    consumePendingBnetConnect,
    maybeRefreshJoinGameList,
  }
}
