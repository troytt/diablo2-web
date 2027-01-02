/**
 * Session connection establishment, lobby operations, game entry, adapter attachment,
 * and transport URL resolution (`src/client/session/session-connect.ts`).
 *
 * Strict import boundary: imports only from `src/netproto/index.ts`.
 */

import {
  BncsCreateAccountError,
  createWsBridgeResolver,
  getLocalLobbyProvider,
  normalizeExplicitRealmApiBaseUrl,
  resolveRealmApiBaseUrl,
  type CharSummary,
  type ChatEvent,
  type CloseReason,
  type D2OnlineFlow,
  type D2OnlineSessionLost,
  type EndpointResolver,
  type GameCreateSpec,
  type GameInfoDetail,
  type GameListEntry,
  type GameServerAdapter,
  type RealmSummary,
} from '../../netproto/index.ts'
import { DEFAULT_ONLINE_TRANSPORT, type OnlineTransportMode } from '../settings/client-settings.ts'
import {
  DuplicateCharacterLoginError,
  findConflictingCharacterLease,
  formatBnetLoginError,
  formatLobbyGameEnterError,
} from './active-char-lock.ts'
import type {
  AttachGameServerOptions,
  OnlineSessionLoginParams,
  SessionContext,
} from './session-context.ts'
import { DISCONNECT_ERROR_INTERRUPTED_CODE_113C } from './session-disconnect.ts'
import { applyPersistedPlayersToCurrentGame } from './session-event-processor.ts'

const LOBBY_SESSION_LABEL: Readonly<Record<'bncs' | 'mcp', string>> = {
  bncs: 'BNCS',
  mcp: 'MCP realm',
}

export async function establishSession(
  ctx: SessionContext,
  params: OnlineSessionLoginParams,
  createAccount: boolean,
): Promise<{
  readonly realms: readonly RealmSummary[]
  readonly characters: readonly CharSummary[]
}> {
  ctx.releaseActiveCharLease()
  ctx.detachGameServerListeners()
  ctx.gameAdapter = null
  ctx.localProgressionWriter = null
  ctx.localCharacterContext = null
  await ctx.closeFlowQuietly()
  ctx.sessionLostValue = null
  ctx.lostFlow = null
  ctx.disconnectReasonValue = null
  ctx.activeDisconnectErrorValue = null
  ctx.mcpLoggedInChar = null
  ctx.lastIncomingWhisperTargetValue = null
  ctx.lastOutgoingWhisperTargetValue = null
  ctx.usernameValue = params.username
  ctx.loginHostValue = (params.host ?? ctx.defaultHost).trim() || ctx.defaultHost
  ctx.setPhase('connecting')

  let flow: D2OnlineFlow
  const transport = ctx.resolveOnlineTransport(params)
  if (ctx.hasCustomFlowFactory || transport === 'legacy-bncs') {
    let resolver: EndpointResolver
    if (params.wsBridgeBaseUrl) {
      resolver = createWsBridgeResolver(parseWsBridgeUrl(params.wsBridgeBaseUrl))
    } else if (!ctx.hasCustomResolver && !ctx.customWsBridgeBaseUrl) {
      const targetWsBase = ctx.resolveWsBridgeBaseUrl(ctx.loginHostValue)
      if (targetWsBase !== ctx.resolverWsBase) {
        ctx.resolverWsBase = targetWsBase
        ctx.resolver = createWsBridgeResolver(parseWsBridgeUrl(targetWsBase))
      }
      resolver = ctx.resolver
    } else {
      resolver = ctx.resolver
    }

    flow = ctx.flowFactory({
      resolver,
      bnetHost: ctx.loginHostValue,
      bnetPort: params.bncsPort ?? ctx.defaultBncsPort,
      itemTables: ctx.itemTables,
      tap: ctx.packetTap,
    })
  } else {
    let baseUrl: string
    if (params.realmApiBaseUrl !== undefined) {
      const normalized = normalizeExplicitRealmApiBaseUrl(params.realmApiBaseUrl)
      if (normalized === null) {
        throw new Error('OnlineSession.login: invalid realmApiBaseUrl (expected http:// or https:// without credentials)')
      }
      baseUrl = normalized
    } else {
      baseUrl = ctx.customRealmApiBaseUrl ?? ctx.resolveRealmApiUrl(ctx.loginHostValue)
    }
    flow = ctx.realmFlowFactory({
      baseUrl,
      itemTables: ctx.itemTables,
      tap: ctx.packetTap,
      ...(ctx.realmFetchFn !== undefined ? { fetchFn: ctx.realmFetchFn } : {}),
      ...(ctx.realmWebSocketCtor !== undefined
        ? { WebSocketCtor: ctx.realmWebSocketCtor }
        : {}),
    })
  }

  bindFlowListeners(ctx, flow)
  ctx.flow = flow

  try {
    if (createAccount) {
      await flow.createAccount(params.username, params.password)
    }
    await flow.login(params.username, params.password)
    const realms = await flow.listRealms()
    ctx.realmsValue = realms
    const chosenRealm = realms[params.realmIndex ?? 0] ?? realms[0] ?? null
    ctx.selectedRealmValue = chosenRealm

    const characters = await flow.enterRealm(chosenRealm?.title)
    if (ctx.flow !== flow) {
      throw ctx.sessionLostFor(flow) ?? new Error('OnlineSession.login: superseded by a newer login')
    }
    ctx.charactersValue = characters
    if (characters.length > 0 && !ctx.selectedCharValue) {
      ctx.selectedCharValue = characters[0]!.name
    }
    ctx.setPhase('lobby')
    return { realms, characters }
  } catch (err) {
    const lost = ctx.sessionLostFor(flow)
    if (lost) throw lost
    if (ctx.flow !== flow) {
      // A newer login replaced this attempt; its state belongs to the newer attempt.
      throw err
    }
    // Rejected login or account creation: the attempt's connections are closed.
    // For BncsCreateAccountError, keep disconnectReasonValue null so the in-canvas
    // PopUpOkCancel2.dc6 modal displays without a redundant DOM disconnect banner.
    ctx.pendingFlowClose = ctx.closeFlowQuietly()
    ctx.disconnectReasonValue =
      err instanceof BncsCreateAccountError ? null : formatBnetLoginError(err)
    ctx.setPhase('disconnected')
    throw err
  }
}

  /**
   * Enter Battle.net chat (`SID_ENTERCHAT 0x0A` / `/ws/chat` auth) on arriving in the lobby.
   * Classic BNCS flows (`notifyJoin` present) also send `SID_JOINCHANNEL (0x0C, "Diablo II", 0x05)`
   * per `Bnclient.dll 0x6ff2c62e..0x6ff2c678`; `RealmOnlineFlow` auto-joins its default channel on auth.
   */
export async function enterLobbyChat(ctx: SessionContext, flow: D2OnlineFlow): Promise<void> {
  if (typeof flow.enterChat !== 'function') return
  try {
    await flow.enterChat()
    if (
      ctx.flow === flow &&
      typeof flow.notifyJoin === 'function' &&
      typeof flow.joinChannel === 'function'
    ) {
      await flow.joinChannel('Diablo II', 0x05)
    }
  } catch (err) {
    if (ctx.sessionLostFor(flow)) {
      throw ctx.sessionLostFor(flow)!
    }
    // Best-effort: do not block lobby entry if a mock or custom flow omits enterChat.
    void err
  }
}

export async function selectSessionCharacter(ctx: SessionContext, name: string): Promise<void> {
  await ctx.lobbyOp('selectCharacter', 'mcp', async (flow) => {
    await flow.selectCharacter(name)
    await ctx.enterLobbyChat(flow)
  })
  ctx.selectedCharValue = name
  ctx.mcpLoggedInChar = name
  const charMeta = ctx.charactersValue.find((c) => c.name === name)
  if (charMeta) {
    ctx.world.self.name = charMeta.name
    ctx.world.self.charClass = charMeta.charClass
  } else {
    ctx.world.self.name = name
  }
  ctx.syncAudioSkillPacks()
  ctx.hudModel.syncFromWorld()
  ctx.emitState()
}

  /**
   * Ensure the selected character has been logged into the MCP realm via `0x07 MCP_CHARLOGON`
   * before sending lobby packets (`0x05 MCP_GAMELIST`, `0x06 MCP_GAMEINFO`, `0x03 MCP_CREATEGAME`,
   * `0x04 MCP_JOINGAME`). On PvPGN `d2cs`, sending lobby packets in `d2cs_conn_state_authed`
   * immediately closes the MCP socket.
   */
async function ensureMcpCharLoggedIn(ctx: SessionContext, flow: D2OnlineFlow): Promise<void> {
  const targetChar = ctx.selectedCharValue || ctx.charactersValue[0]?.name || null
  if (!targetChar) return
  if (
    ctx.mcpLoggedInChar === null ||
    ctx.mcpLoggedInChar.toLowerCase() !== targetChar.toLowerCase()
  ) {
    await flow.selectCharacter(targetChar)
    ctx.selectedCharValue = targetChar
    ctx.mcpLoggedInChar = targetChar
  }
}

export async function listSessionGames(
  ctx: SessionContext,
  filter = '',
  options?: {
    readonly flags?: number | undefined
    readonly onGame?: ((game: GameListEntry, games: readonly GameListEntry[]) => void) | undefined
  },
): Promise<readonly GameListEntry[]> {
  return await ctx.lobbyOp('listGames', 'mcp', async (flow) => {
    await ensureMcpCharLoggedIn(ctx, flow)
    const games = await flow.listGames(filter, {
      flags: options?.flags,
      onGame: (game, partialGames) => {
        ctx.gamesValue = [...partialGames]
        ctx.emitState()
        options?.onGame?.(game, ctx.gamesValue)
      },
    })
    ctx.gamesValue = games
    ctx.emitState()
    return games
  })
}

export async function getSessionGameInfo(
  ctx: SessionContext,
  name: string,
): Promise<GameInfoDetail> {
  return await ctx.lobbyOp('getGameInfo', 'mcp', async (flow) => {
    await ensureMcpCharLoggedIn(ctx, flow)
    return await flow.getGameInfo(name)
  })
}

  /**
   * Create & join or join an existing D2GS game, binding the `GameServerAdapter` to `ClientWorld`.
   */
export async function enterSessionGame(
  ctx: SessionContext,
  request:
    | { readonly mode: 'create'; readonly spec: GameCreateSpec }
    | { readonly mode: 'join'; readonly name: string; readonly password?: string | undefined },
): Promise<GameServerAdapter> {
  if (
    ctx.mapService &&
    typeof (ctx.mapService as { ensureLoaded?: () => Promise<unknown> }).ensureLoaded ===
      'function'
  ) {
    await (ctx.mapService as { ensureLoaded: () => Promise<unknown> }).ensureLoaded()
  }
  const isLocalStandalone = !ctx.flow && ctx.localCharacterContext !== null
  let effectiveSpec: GameCreateSpec | undefined
  if (request.mode === 'create') {
    if (isLocalStandalone) {
      effectiveSpec =
        ctx.persistedPlayersCount !== null &&
        ctx.persistedPlayersCount >= 1 &&
        ctx.persistedPlayersCount <= 8 &&
        request.spec.playersX === undefined
          ? { ...request.spec, playersX: ctx.persistedPlayersCount }
          : request.spec
    } else if (request.spec.playersX !== undefined) {
      const { playersX: _ignored, ...realmSpec } = request.spec
      effectiveSpec = realmSpec
    } else {
      effectiveSpec = request.spec
    }
  }
  if (isLocalStandalone && effectiveSpec?.playersX !== undefined) {
    getLocalLobbyProvider()?.setPersistedPlayersX?.(effectiveSpec.playersX)
  }
  if (!ctx.flow && ctx.localCharacterContext) {
    const localLobby = getLocalLobbyProvider()
    if (localLobby) {
      const charName =
        ctx.selectedCharValue || ctx.localCharacterContext.selectedName || ctx.world.self.name
      const targetGameName = request.mode === 'create' ? effectiveSpec!.name : request.name
      const adapter = await localLobby.enterGame({
        mode: request.mode,
        charName,
        gameName: targetGameName,
        name: targetGameName,
        difficulty: effectiveSpec?.difficulty ?? ctx.world.difficulty,
        playersX: effectiveSpec?.playersX ?? ctx.persistedPlayersCount ?? undefined,
        spec: effectiveSpec,
      })
      const refreshedChars = await localLobby.listCharacters()
      const nextLocalCtx: NonNullable<AttachGameServerOptions['localCharacter']> = {
        characters: refreshedChars.length > 0 ? refreshedChars : ctx.localCharacterContext.characters,
        selectedName: charName,
        writeProgression: ctx.localCharacterContext.writeProgression,
      }
      ctx.activeGameNameValue = targetGameName
      ctx.attachGameServer(adapter, { localCharacter: nextLocalCtx })
      ctx.emitState()
      return adapter
    }
  }
  return await ctx.lobbyOp('enterGame', 'mcp', async (flow) => {
    await ensureMcpCharLoggedIn(ctx, flow)
    const charName = ctx.selectedCharValue || ctx.world.self.name
    const host = ctx.loginHostValue || ctx.defaultHost
    const targetGameName = request.mode === 'create' ? effectiveSpec!.name : request.name
    if (charName && ctx.leaseStorage) {
      const conflict = findConflictingCharacterLease(
        ctx.leaseStorage,
        host,
        charName,
        ctx.tabId,
      )
      if (conflict) {
        const dupErr = new DuplicateCharacterLoginError(charName, conflict.gameName)
        ctx.disconnectReasonValue = dupErr.message
        ctx.setPhase('lobby')
        throw dupErr
      }
    }
    ctx.acquireOrRefreshActiveCharLease(targetGameName)
    ctx.setPhase('entering-game')
    ctx.resetForGameInit()
    try {
      let adapter: GameServerAdapter
      const enteredPassword =
        request.mode === 'create'
          ? (effectiveSpec!.password ?? '').trim()
          : (request.password ?? '').trim()
      if (request.mode === 'create') {
        await flow.createGame(effectiveSpec!)
        adapter = await flow.joinGame(effectiveSpec!.name, effectiveSpec!.password ?? '')
      } else {
        adapter = await flow.joinGame(request.name, request.password ?? '')
      }

      ctx.activeGameNameValue = targetGameName
      ctx.acquireOrRefreshActiveCharLease(targetGameName)
      if (typeof flow.leaveChat === 'function') {
        void flow.leaveChat().catch(() => {})
      }
      if (typeof flow.notifyJoin === 'function') {
        void flow.notifyJoin(targetGameName, enteredPassword).catch(() => {})
      }
      ctx.attachGameServer(adapter)
      return adapter
    } catch (err) {
      ctx.releaseActiveCharLease()
      if (!ctx.sessionLostFor(flow)) {
        // Game creation/join refused while BNCS/MCP stay up (1.13c stays in the lobby).
        ctx.disconnectReasonValue = formatLobbyGameEnterError(err, charName)
        ctx.setPhase('lobby')
      }
      throw err
    }
  })
}

  /**
   * Attach a live or mock `GameServerAdapter` directly to this session.
   *
   * Without an online flow (Single Player `LocalLoopbackAdapter`, replay harness, tests) the attach
   * starts a new game lifecycle, so it runs the same 1.13c game-init reset as `enterGame` every time a
   * new adapter is attached — also after `leaveGame` already cleared the previous adapter.
   * `options.localCharacter` binds the Single Player character so `completeGame` works offline.
   */
export function attachSessionGameServer(
  ctx: SessionContext,
  adapter: GameServerAdapter,
  options?: AttachGameServerOptions,
): void {
  const reattach = ctx.gameAdapter === adapter
  ctx.detachGameServerListeners()
  const local = options?.localCharacter
  if (local) {
    if (ctx.flow) {
      throw new Error(
        'OnlineSession.attachGameServer: a local character context needs a standalone (offline) session',
      )
    }
    const selected = local.characters.find((c) => c.name === local.selectedName)
    if (!selected) {
      throw new Error(
        `OnlineSession.attachGameServer: local character "${local.selectedName}" is not in the local character list`,
      )
    }
    ctx.charactersValue = [...local.characters]
    ctx.selectedCharValue = selected.name
    ctx.localProgressionWriter = local.writeProgression
    ctx.localCharacterContext = local
    if (!ctx.activeGameNameValue) {
      ctx.activeGameNameValue = `${selected.name}1`
    }
    ctx.world.self.name = selected.name
    ctx.world.self.charClass = selected.charClass
  } else if (!ctx.flow && !reattach) {
    ctx.localProgressionWriter = null
    ctx.localCharacterContext = null
  }
  if (!ctx.flow) {
    // A standalone adapter (single player, replay harness or tests) starts its own session lifecycle.
    if (!reattach) {
      ctx.resetForGameInit()
    }
    ctx.sessionLostValue = null
    ctx.lostFlow = null
  }
  if (!reattach) {
    ctx.appliedPersistedPlayersForGame = false
    ctx.c2sDedupe.reset()
    ctx.seedClassicEndgameFlagsFromSelectedChar()
  }
  ctx.rateLimiter.reset()
  ctx.gameAdapter = adapter
  ctx.world.gameType = ctx.localCharacterContext !== null && ctx.flow === null ? 0 : 3
  ctx.disconnectReasonValue = null
  ctx.activeDisconnectErrorValue = null
  ctx.setPhase('ingame')

  if (typeof adapter.onBatch === 'function') {
    ctx.unsubGameBatch = adapter.onBatch((phase) => {
      if (phase === 'start') {
        ctx.adapterBatchDepth += 1
        ctx.beginHudSyncBatch()
      } else if (ctx.adapterBatchDepth > 0) {
        ctx.adapterBatchDepth -= 1
        ctx.endHudSyncBatch()
      }
    })
  }
  ctx.unsubGameEvent = adapter.onEvent((ev) => {
    ctx.handleServerEvent(ev)
  })

  if (!reattach) {
    applyPersistedPlayersToCurrentGame(ctx)
  }

  if (typeof adapter.onClose === 'function') {
    ctx.unsubGameClose = adapter.onClose((reason: CloseReason) => {
      if (ctx.gameAdapter !== adapter) return
      // Our own LeaveGame (C2S 0x69 / local save-and-exit) closing the game is not a lost session.
      if (ctx.leavingAdapter === adapter) return
      if (ctx.phaseValue === 'ingame' || ctx.phaseValue === 'entering-game') {
        // D2Client.dll 0x6FAF355A (`SetDisconnectError`): when Classic endgame (`[0x6FBCC388] != 0`)
        // or Expansion completion (`[0x6FBCC3B0] != 0`) is armed, suppress disconnect error alerts
        // and transition cleanly through the post-game victory screen flow (`0x6FAF51E3`).
        if (ctx.world.questLog.classicEndgameTitleFlag || ctx.pendingGameCompletionValue !== null) {
          void ctx.leaveGame()
          return
        }
        const technical =
          reason.kind === 'error'
            ? `D2GS game connection error: ${reason.error.message}`
            : reason.kind === 'remote'
              ? `D2GS game connection closed by server${reason.code !== undefined ? ` (code ${reason.code})` : ''}`
              : 'D2GS game connection closed'
        if (ctx.flow !== null && ctx.flow.state !== 'closed') {
          ctx.handleGameDisconnectError({
            errorCode: DISCONNECT_ERROR_INTERRUPTED_CODE_113C,
            cause: reason.kind === 'error' ? 'error' : 'closed',
            technical,
          })
        } else {
          ctx.handleSessionLost({
            session: 'd2gs',
            cause: reason.kind === 'error' ? 'error' : 'closed',
            technical,
          })
        }
      }
    })
  } else {
    ctx.unsubGameClose = null
  }

  if (typeof adapter.onControl === 'function') {
    ctx.unsubGameControl = adapter.onControl((ctrl) => {
      if (ctx.gameAdapter !== adapter) return
      if (typeof ctrl.paused === 'boolean') {
        ctx.setWorldPaused(ctrl.paused)
      }
    })
    if (typeof adapter.lastControl?.paused === 'boolean') {
      ctx.setWorldPaused(adapter.lastControl.paused)
    }
  } else {
    ctx.unsubGameControl = null
  }
}

/**
 * Run a pre-game operation that needs a live BNCS/MCP session.
 */
export async function runSessionLobbyOp<T>(
  ctx: SessionContext,
  op: string,
  required: 'bncs' | 'mcp',
  fn: (flow: D2OnlineFlow) => Promise<T>,
): Promise<T> {
  const flow = ctx.flow
  if (!flow || ctx.sessionLostValue) {
    throw ctx.handleSessionLost({
      session: required,
      cause: 'not_connected',
      technical: `${LOBBY_SESSION_LABEL[required]} session is not connected for ${op}`,
    })
  }
  try {
    return await fn(flow)
  } catch (err) {
    throw ctx.sessionLostFor(flow) ?? err
  }
}

export function resolveSessionOnlineTransport(
  ctx: SessionContext,
  params?: Pick<OnlineSessionLoginParams, 'onlineTransport' | 'realmApiBaseUrl' | 'wsBridgeBaseUrl'>,
): OnlineTransportMode {
  if (params?.onlineTransport !== undefined) return params.onlineTransport
  if (params?.realmApiBaseUrl !== undefined) return 'realm-api'
  if (params?.wsBridgeBaseUrl !== undefined) return 'legacy-bncs'
  if (ctx.explicitOnlineTransport !== undefined) return ctx.explicitOnlineTransport
  if (ctx.customRealmApiBaseUrl !== undefined) return 'realm-api'
  if (ctx.hasCustomResolver || ctx.customWsBridgeBaseUrl !== undefined) return 'legacy-bncs'
  return ctx.settingsStore.get().onlineTransport ?? DEFAULT_ONLINE_TRANSPORT
}

export function resolveSessionRealmApiUrl(ctx: SessionContext, serverHost?: string): string {
  const pageProtocol =
    typeof window !== 'undefined' && window.location ? window.location.protocol : undefined
  return resolveRealmApiBaseUrl(serverHost ?? ctx.defaultHost, pageProtocol)
}

export function resolveSessionWsBridgeBaseUrl(serverHost?: string): string {
  const rawHost = (serverHost || 'www.laiseek.xyz').trim()
  const explicitSchemeMatch = /^(wss?|https?):\/\//i.exec(rawHost)
  const cleanHost = rawHost
    .replace(/^(wss?|https?):\/\//i, '')
    .replace(/\/.*$/, '')
  const isLocalHost =
    cleanHost === 'localhost' ||
    cleanHost.startsWith('localhost:') ||
    cleanHost === '127.0.0.1' ||
    cleanHost.startsWith('127.0.0.1:') ||
    cleanHost === '[::1]' ||
    cleanHost.startsWith('[::1]:')
  let scheme: 'wss' | 'ws'
  if (explicitSchemeMatch) {
    const proto = explicitSchemeMatch[1]!.toLowerCase()
    scheme = proto === 'wss' || proto === 'https' ? 'wss' : 'ws'
  } else {
    // All remote servers (e.g. d2.laiseek.xyz, www.laiseek.xyz) use wss:// over TLS 443
    // even when the web client itself is served from http://localhost:8080.
    scheme =
      !isLocalHost ||
      (typeof window !== 'undefined' && window.location?.protocol === 'https:')
        ? 'wss'
        : 'ws'
  }
  return `${scheme}://${cleanHost}/d2net`
}

export function parseWsBridgeUrl(wsBase: string): {
  readonly host: string
  readonly scheme: 'wss' | 'ws'
  readonly basePath: string
} {
  try {
    const parsed = new URL(wsBase)
    const scheme: 'wss' | 'ws' =
      parsed.protocol === 'wss:' || parsed.protocol === 'https:' ? 'wss' : 'ws'
    const basePath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '/d2net'
    return {
      host: parsed.host || 'www.laiseek.xyz',
      scheme,
      basePath,
    }
  } catch {
    return {
      host: 'www.laiseek.xyz',
      scheme: 'wss',
      basePath: '/d2net',
    }
  }
}

function bindFlowListeners(ctx: SessionContext, flow: D2OnlineFlow): void {
  ctx.unsubFlowState?.()
  ctx.unsubFlowLost?.()
  ctx.unsubFlowGameDisconnected?.()
  ctx.unsubFlowChat?.()

  ctx.unsubFlowState = flow.onState(() => {
    if (ctx.flow !== flow) return
    ctx.emitState()
  })

  ctx.unsubFlowLost = flow.onSessionLost((ev: D2OnlineSessionLost) => {
    if (ctx.flow !== flow) return
    ctx.handleSessionLost({ session: ev.session, cause: ev.cause, technical: ev.message })
  })

  if (typeof flow.onGameDisconnected === 'function') {
    ctx.unsubFlowGameDisconnected = flow.onGameDisconnected((ev: D2OnlineSessionLost) => {
      if (ctx.flow !== flow) return
      if (ctx.world.questLog.classicEndgameTitleFlag || ctx.pendingGameCompletionValue !== null) {
        void ctx.leaveGame()
        return
      }
      ctx.handleGameDisconnectError({
        errorCode: DISCONNECT_ERROR_INTERRUPTED_CODE_113C,
        cause: ev.cause,
        technical: ev.message,
      })
    })
  } else {
    ctx.unsubFlowGameDisconnected = null
  }

  if (typeof flow.onChatEvent === 'function') {
    ctx.unsubFlowChat = flow.onChatEvent((ev: ChatEvent) => {
      if (ctx.flow !== flow) return
      ctx.handleBncsChatEvent(ev)
    })
  } else {
    ctx.unsubFlowChat = null
  }
}
