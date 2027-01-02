/**
 * Battle.net & Single-Player frontend async action handlers (login, character CRUD,
 * game create/join, lobby chat, and debounced join-game name probing).
 */

import {
  BncsCreateAccountError,
  getLocalLobbyProvider,
  type CharClassId,
} from '../../netproto/index.ts'
import {
  appendIncomingLobbyChatMessage,
  applyCreateAccountServerError,
  applyOnlineCharactersToFlowState,
  isDifficultyUnlocked,
  isRealmGameInfoOpen,
  isRealmGameStatusCompatibleWithCharacter,
  openPopupModal,
  recordRecentRealmGameName,
  removeRecentRealmGameName,
  resetHeroAvatarAnims,
  resetLobbyGameFormState,
  returnToLoginAfterSessionLoss,
  setBnetConnectStage,
  type BnetFlowState,
} from '../frontend/flow-state.ts'
import type { FrontendAsyncHandlers, FrontendRenderer } from '../frontend/frontend-renderer.ts'
import {
  SessionLostError,
  formatBnetLoginError,
  formatCharacterActionError,
  formatCharacterCreateError,
  formatLobbyGameEnterError,
  parseMcpGameErrorStatus,
  type OnlineSession,
} from '../session/online-session.ts'
import type { SettingsStore } from '../settings/settings-store.ts'
import type { Toolbar } from '../toolbar/toolbar.ts'
import type {
  PlayAppAssetPreloader,
  PlayAppState,
  SinglePlayerController,
} from './app-types.ts'

export interface CreateFrontendAsyncHandlersDeps {
  readonly state: PlayAppState
  readonly settingsStore: SettingsStore
  readonly toolbar: Toolbar
  readonly session: OnlineSession
  readonly frontendRenderer: FrontendRenderer
  readonly assetPreloader: PlayAppAssetPreloader
  readonly singlePlayer: SinglePlayerController
  readonly assertSinglePlayerAllowed: () => void
  readonly closeAllModals: () => void
  readonly syncVisibility: () => void
  readonly setBnetConnectPending: (pending: boolean) => void
  readonly refreshJoinGameList: (st: BnetFlowState, nowMs?: number) => Promise<void>
  readonly fetchJoinGameDetails: (st: BnetFlowState, gameName: string) => Promise<void>
}

export function createFrontendAsyncHandlers(
  deps: CreateFrontendAsyncHandlersDeps,
): FrontendAsyncHandlers {
  const {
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
    setBnetConnectPending,
    refreshJoinGameList,
    fetchJoinGameDetails,
  } = deps

  /** One login attempt at a time: concurrent attempts used to replace each other's live session. */
  let loginInFlight = false
  let typedJoinGameProbeSeq = 0
  let typedJoinGameProbeTimer: ReturnType<typeof setTimeout> | null = null

  const baseAsyncHandlers: FrontendAsyncHandlers = {
    onFrontendStageChange: () => {
      singlePlayer.syncSinglePlayerSavesToolbarButton()
    },
    onConnect: async (st) => {
      st.playMode = 'bnet'
      singlePlayer.syncSinglePlayerSavesToolbarButton()
      setBnetConnectPending(true)
      setBnetConnectStage(st, 0, frontendRenderer.getLocalizedStrings())
      st.lastError = null
      st.loginError = null
      toolbar.setConnectionState({ phase: 'connecting', rttMs: null })
      frontendRenderer.render(performance.now())
      await Promise.resolve()
      if (st.stage !== 'bnet_connecting') {
        setBnetConnectPending(false)
        return
      }
      setBnetConnectStage(st, 2, frontendRenderer.getLocalizedStrings())
      frontendRenderer.render(performance.now())
      await Promise.resolve()
      if (st.stage === 'bnet_connecting') {
        setBnetConnectPending(false)
        setBnetConnectStage(st, 3, frontendRenderer.getLocalizedStrings())
        st.statusText = ''
        st.stage = 'bnet_login'
        st.stageTicks = 0
        st.activeInput = st.accountName.trim().length > 0 ? 'accountPassword' : 'accountName'
        frontendRenderer.render(performance.now())
      }
    },
    onLogin: async (st, createNewAccount) => {
      const username = st.accountName.trim()
      const password = st.accountPassword
      if (!username) {
        return
      }
      if (loginInFlight) return
      loginInFlight = true
      const localizedStrings = frontendRenderer.getLocalizedStrings() as unknown as Record<
        string,
        string | undefined
      >
      st.statusText = localizedStrings['5174'] ?? localizedStrings.accessingAccount ?? ''
      st.loginError = null
      st.lastError = null
      frontendRenderer.render(performance.now())
      const targetHost = settingsStore.get().serverHost || 'www.laiseek.xyz'
      try {
        const res = createNewAccount
          ? await session.createAccountAndLogin({ username, password, host: targetHost })
          : await session.login({ username, password, host: targetHost })
        try {
          window.localStorage?.setItem('d2_last_bnet_account', username)
        } catch {
          // Ignore localStorage write errors
        }
        if (res.realms[0]) {
          st.gateway = res.realms[0].title
        }
        st.statusText = ''
        applyOnlineCharactersToFlowState(st, res.characters, {
          stayOnCharSelect: Boolean(createNewAccount),
        })
        assetPreloader.preloadSelectedCharacterAssets(st)
      } catch (err) {
        st.statusText = ''
        if (err instanceof BncsCreateAccountError) {
          applyCreateAccountServerError(
            st,
            err.status,
            frontendRenderer.getLocalizedStrings() as unknown as Record<string, unknown>,
          )
        } else if (!(err instanceof SessionLostError)) {
          // A lost session was already routed to the login screen by `onSessionLost`.
          const friendlyMsg = formatBnetLoginError(err)
          st.loginError = friendlyMsg
          st.lastError = friendlyMsg
          openPopupModal(st, friendlyMsg, 'bnet_login')
        }
      } finally {
        loginInFlight = false
      }
      frontendRenderer.render(performance.now())
    },
    onCreateCharacter: async (st) => {
      const name = st.charName.trim()
      if (!name || name.length < 2 || name.length > 15 || !st.selectedClass) {
        return
      }
      st.statusText = ''
      st.charCreateError = null
      st.lastError = null
      frontendRenderer.render(performance.now())
      try {
        const classMap: Record<string, CharClassId> = {
          am: 0,
          so: 1,
          ne: 2,
          pa: 3,
          ba: 4,
          dz: 5,
          as: 6,
        }
        const classId = st.selectedClass === null ? undefined : classMap[st.selectedClass]
        if (classId === undefined) throw new Error(`Unknown selected class ${String(st.selectedClass)}`)
        if (st.playMode === 'single') {
          assertSinglePlayerAllowed()
          const lobby = getLocalLobbyProvider()
          if (!lobby) throw new Error('Single Player local server provider is not registered')
          await lobby.createCharacter({
            name,
            classId,
            hardcore: st.isHardcore,
            expansion: st.isExpansion,
            ladder: false,
          })
          await singlePlayer.persistSinglePlayerSavesToStorage()
          const chars = await lobby.listCharacters()
          applyOnlineCharactersToFlowState(st, chars, { stayOnCharSelect: true })
          st.onlineConnected = false
          const createdIdx = st.roster.findIndex((c) => c.name.toLowerCase() === name.toLowerCase())
          if (createdIdx >= 0) {
            st.selectedSlotIndex = createdIdx
          }
          st.charName = ''
          st.selectedClass = null
          assetPreloader.preloadSelectedCharacterAssets(st)
          await singlePlayer.startSinglePlayerGame(st, name)
          return
        }
        const chars = await session.createCharacter({
          name,
          classId,
          hardcore: st.isHardcore,
          expansion: st.isExpansion,
          ladder: st.isLadder,
        })
        session.audioRuntime.playOptionsMusic()
        applyOnlineCharactersToFlowState(st, chars)
        assetPreloader.preloadSelectedCharacterAssets(st)
      } catch (err) {
        if (err instanceof SessionLostError) return
        const friendlyMsg = formatCharacterCreateError(err)
        st.charCreateError = friendlyMsg
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'char_create')
      }
      frontendRenderer.render(performance.now())
    },
    onDeleteCharacter: async (st, charName) => {
      st.statusText = ''
      st.lastError = null
      frontendRenderer.render(performance.now())
      try {
        if (st.playMode === 'single') {
          assertSinglePlayerAllowed()
          const lobby = getLocalLobbyProvider()
          if (!lobby) throw new Error('Single Player local server provider is not registered')
          await lobby.deleteCharacter(charName)
          await singlePlayer.persistSinglePlayerSavesToStorage()
          const chars = await lobby.listCharacters()
          applyOnlineCharactersToFlowState(st, chars, { stayOnCharSelect: true })
          st.onlineConnected = false
        } else {
          const chars = await session.deleteCharacter(charName)
          applyOnlineCharactersToFlowState(st, chars)
        }
      } catch (err) {
        if (err instanceof SessionLostError) return
        const friendlyMsg = formatCharacterActionError(err, 'delete')
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'char_select')
      }
      frontendRenderer.render(performance.now())
    },
    onConvertCharacter: async (st, charName) => {
      st.statusText = ''
      st.lastError = null
      frontendRenderer.render(performance.now())
      try {
        if (st.playMode === 'single') {
          assertSinglePlayerAllowed()
          const lobby = getLocalLobbyProvider()
          if (!lobby) throw new Error('Single Player local server provider is not registered')
          const chars =
            typeof lobby.convertCharacterToExpansion === 'function'
              ? await lobby.convertCharacterToExpansion(charName)
              : await lobby.listCharacters()
          await singlePlayer.persistSinglePlayerSavesToStorage()
          applyOnlineCharactersToFlowState(st, chars, { stayOnCharSelect: true })
          st.onlineConnected = false
        } else {
          const chars = await session.convertCharacterToExpansion(charName)
          applyOnlineCharactersToFlowState(st, chars)
        }
      } catch (err) {
        if (err instanceof SessionLostError) return
        const friendlyMsg = formatCharacterActionError(err, 'upgrade')
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'char_select')
      }
      frontendRenderer.render(performance.now())
    },
    onSelectCharacter: async (st) => {
      const selected = st.roster[st.selectedSlotIndex]
      if (!selected) return
      st.statusText = ''
      st.lastError = null
      frontendRenderer.render(performance.now())
      try {
        if (st.playMode === 'single') {
          assertSinglePlayerAllowed()
          const lobby = getLocalLobbyProvider()
          if (!lobby) throw new Error('Single Player local server provider is not registered')
          await lobby.selectCharacter(selected.name)
          assetPreloader.preloadSelectedCharacterAssets(st)
          await singlePlayer.startSinglePlayerGame(st, selected.name)
          return
        }
        await session.selectCharacter(selected.name)
        st.stage = 'bnet_lobby'
        st.stageTicks = 0
        resetHeroAvatarAnims(st)
        st.lobbySubPanel = 'create'
        resetLobbyGameFormState(st)
        st.activeInput = 'gameName'
        assetPreloader.preloadSelectedCharacterAssets(st)
      } catch (err) {
        if (err instanceof SessionLostError) return
        const friendlyMsg = formatCharacterActionError(err, 'logon')
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'char_select')
      }
      frontendRenderer.render(performance.now())
    },
    onListGames: async (st) => {
      st.lobbySubPanel = 'join'
      st.activeInput = 'gameName'
      st.statusText = ''
      st.lastError = null
      frontendRenderer.render(performance.now())
      await refreshJoinGameList(st)
    },
    onSelectJoinGame: async (st, gameName) => {
      st.selectedGameInfo = null
      st.joinGameDetailsScroll = 0
      frontendRenderer.render(performance.now())
      await fetchJoinGameDetails(st, gameName)
    },
    onTypeJoinGameName: (st, gameName) => {
      if (typedJoinGameProbeTimer !== null) {
        clearTimeout(typedJoinGameProbeTimer)
        typedJoinGameProbeTimer = null
      }
      const trimmed = gameName.trim()
      if (!trimmed) return
      const probeSeq = ++typedJoinGameProbeSeq
      typedJoinGameProbeTimer = setTimeout(() => {
        typedJoinGameProbeTimer = null
        if (
          probeSeq !== typedJoinGameProbeSeq ||
          st.stage !== 'bnet_lobby' ||
          st.lobbySubPanel !== 'join' ||
          st.gameName.trim() !== trimmed
        ) {
          return
        }
        void (async () => {
          try {
            const info = await session.getGameInfo(trimmed)
            if (
              probeSeq !== typedJoinGameProbeSeq ||
              st.stage !== 'bnet_lobby' ||
              st.lobbySubPanel !== 'join' ||
              st.gameName.trim() !== trimmed
            ) {
              return
            }
            if (isRealmGameInfoOpen(info)) {
              const resolvedName = info.name || trimmed
              recordRecentRealmGameName(resolvedName, session.loginHost)
              st.selectedGameInfo = info
              const selectedChar = st.roster[st.selectedSlotIndex]
              if (isRealmGameStatusCompatibleWithCharacter(info.status, selectedChar)) {
                const lower = resolvedName.toLowerCase()
                const existingIdx = st.realmGames.findIndex(
                  (g) => g.name.toLowerCase() === lower,
                )
                const entry = {
                  index: existingIdx >= 0 ? st.realmGames[existingIdx]!.index : 0,
                  name: resolvedName,
                  description: info.description ?? '',
                  playerCount: info.players.length,
                  flags: info.status,
                }
                if (existingIdx >= 0) {
                  const next = [...st.realmGames]
                  next[existingIdx] = entry
                  st.realmGames = next
                } else {
                  st.realmGames = [...st.realmGames, entry]
                }
              }
              frontendRenderer.render(performance.now())
            }
          } catch (err) {
            if (err instanceof SessionLostError) return
          }
        })()
      }, 250)
    },
    onCreateGame: async (st) => {
      const gameName = st.gameName.trim()
      if (!gameName) {
        return
      }
      const maxPlayers = Number.parseInt(st.maxPlayers.trim(), 10)
      if (!Number.isFinite(maxPlayers) || maxPlayers < 1 || maxPlayers > 8) {
        return
      }
      let levelDiff = 0xff
      if (st.charDifferenceEnabled) {
        const parsedDiff = Number.parseInt(st.charDifference.trim(), 10)
        if (!Number.isFinite(parsedDiff) || parsedDiff < 1 || parsedDiff > 99) {
          return
        }
        levelDiff = parsedDiff
      }
      const selectedChar = st.roster[st.selectedSlotIndex]
      if (selectedChar && !isDifficultyUnlocked(selectedChar, st.difficulty)) {
        const diffErr = new Error(
          `Difficulty "${st.difficulty}" is not unlocked for character "${selectedChar.name}" (progression=${selectedChar.progression})`,
        )
        const friendlyMsg = formatLobbyGameEnterError(diffErr, selectedChar.name)
        st.createGameError = friendlyMsg
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'bnet_lobby')
        frontendRenderer.render(performance.now())
        return
      }
      const diffNum: 0 | 1 | 2 =
        st.difficulty === 'hell' ? 2 : st.difficulty === 'nightmare' ? 1 : 0
      closeAllModals()
      st.stage = 'door_loading'
      st.stageTicks = 0
      st.doorFrame = 0
      st.sceneReady = false
      st.createGameError = null
      st.lastError = null
      st.popupModal = null
      st.popup = null
      st.statusText = ''
      frontendRenderer.render(performance.now())
      try {
        await assetPreloader.getInGameAssetsPromise()
        await session.enterGame({
          mode: 'create',
          spec: {
            name: gameName,
            password: st.gamePassword,
            description: st.gameDescription,
            difficulty: diffNum,
            maxPlayers,
            levelDiff,
          },
        })
        recordRecentRealmGameName(gameName, session.loginHost)
        st.sceneReady = true
        st.stage = 'in_game'
        st.stageTicks = 0
        st.tickAccumulatorMs = 0
        st.lastFrameTimeMs = null
        state.inGameView = true
        syncVisibility()
      } catch (err) {
        if (err instanceof SessionLostError) {
          state.inGameView = false
          assetPreloader.resetOwnHeroArtKicked()
          session.audioRuntime.playTitleMusic()
          returnToLoginAfterSessionLoss(st, err.event.reason)
          syncVisibility()
          frontendRenderer.render(performance.now())
          return
        }
        const mcpStatus = parseMcpGameErrorStatus(err)
        if (mcpStatus?.kind === 'create' && mcpStatus.status === 0x1f) {
          // 0x1F = A Game Already Exists With That Name: record it so switching to Join Game probes and displays it
          recordRecentRealmGameName(gameName, session.loginHost)
        }
        const friendlyMsg = formatLobbyGameEnterError(
          err,
          selectedChar?.name ?? session.selectedChar,
        )
        session.audioRuntime.playTitleMusic()
        st.stage = 'bnet_lobby'
        st.stageTicks = 0
        st.doorFrame = 0
        st.sceneReady = false
        st.tickAccumulatorMs = 0
        st.lastFrameTimeMs = null
        resetHeroAvatarAnims(st)
        st.createGameError = friendlyMsg
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'bnet_lobby')
        syncVisibility()
        frontendRenderer.render(performance.now())
      }
    },
    onJoinGame: async (st, gameName, gamePassword) => {
      const selectedChar = st.roster[st.selectedSlotIndex]
      closeAllModals()
      st.stage = 'door_loading'
      st.stageTicks = 0
      st.doorFrame = 0
      st.sceneReady = false
      st.createGameError = null
      st.lastError = null
      st.popupModal = null
      st.popup = null
      st.statusText = ''
      frontendRenderer.render(performance.now())
      try {
        await assetPreloader.getInGameAssetsPromise()
        await session.enterGame({
          mode: 'join',
          name: gameName,
          password: gamePassword,
        })
        recordRecentRealmGameName(gameName, session.loginHost)
        st.sceneReady = true
        st.stage = 'in_game'
        st.stageTicks = 0
        st.tickAccumulatorMs = 0
        st.lastFrameTimeMs = null
        state.inGameView = true
        syncVisibility()
      } catch (err) {
        if (err instanceof SessionLostError) {
          state.inGameView = false
          assetPreloader.resetOwnHeroArtKicked()
          session.audioRuntime.playTitleMusic()
          returnToLoginAfterSessionLoss(st, err.event.reason)
          syncVisibility()
          frontendRenderer.render(performance.now())
          return
        }
        const mcpStatus = parseMcpGameErrorStatus(err)
        if (mcpStatus?.kind === 'join') {
          if (mcpStatus.status === 0x2a) {
            removeRecentRealmGameName(gameName, session.loginHost)
            st.realmGames = st.realmGames.filter(
              (g) => g.name.toLowerCase() !== gameName.toLowerCase(),
            )
            if (st.selectedGameName.toLowerCase() === gameName.toLowerCase()) {
              st.selectedGameName = ''
              st.selectedGameInfo = null
            }
          } else {
            recordRecentRealmGameName(gameName, session.loginHost)
          }
        }
        const friendlyMsg = formatLobbyGameEnterError(
          err,
          selectedChar?.name ?? session.selectedChar,
        )
        session.audioRuntime.playTitleMusic()
        st.stage = 'bnet_lobby'
        st.stageTicks = 0
        st.doorFrame = 0
        st.sceneReady = false
        st.tickAccumulatorMs = 0
        st.lastFrameTimeMs = null
        resetHeroAvatarAnims(st)
        st.createGameError = friendlyMsg
        st.lastError = friendlyMsg
        openPopupModal(st, friendlyMsg, 'bnet_lobby')
        syncVisibility()
        frontendRenderer.render(performance.now())
      }
    },
    onLeaveLobby: () => {
      session.leaveLobbyChat()
    },
    onSendChat: async (st, text) => {
      try {
        await session.sendLobbyChat(text)
      } catch (err) {
        if (err instanceof SessionLostError) return
        const reason = err instanceof Error ? err.message : String(err)
        appendIncomingLobbyChatMessage(
          st,
          {
            kind: 'system',
            source: 'bncs',
            text: `Chat failed: ${reason}`,
            color: 1,
          },
          { inGameView: state.inGameView, sessionPhase: session.phase },
        )
      }
      frontendRenderer.render(performance.now())
    },
  }

  return baseAsyncHandlers
}
