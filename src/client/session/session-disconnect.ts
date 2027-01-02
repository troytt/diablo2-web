/**
 * Session disconnect, game leave, session-loss handling, lease lifecycle,
 * and game-init/world-state reset helpers (`src/client/session/session-disconnect.ts`).
 *
 * Strict import boundary: imports only from `src/netproto/index.ts`.
 */

import {
  resolveD2ClientErrorCode113c,
  type D2OnlineFlow,
  type GameServerAdapter,
} from '../../netproto/index.ts'
import { Environment } from '../../common/world/environment.ts'
import { getTblLang, requireTbl } from '../i18n/lang.ts'
import {
  ACTIVE_CHAR_LEASE_HEARTBEAT_MS,
  releaseActiveCharacterLease,
  writeActiveCharacterLease,
} from './active-char-lock.ts'
import type {
  GameDisconnectErrorEvent,
  OnlineSessionLobbySnapshot,
  OnlineSessionLostCause,
  OnlineSessionLostEvent,
  OnlineSessionLostSource,
  OnlineSessionPhase,
  SessionContext,
  SessionLostErrorLike,
} from './session-context.ts'

export function isOnlineSessionSnapshot(snap: OnlineSessionLobbySnapshot): boolean {
  if (snap.isSinglePlayer === true) return false
  if (snap.flowState !== 'idle') return true
  return (
    snap.phase === 'connecting' ||
    snap.phase === 'lobby' ||
    snap.phase === 'entering-game' ||
    snap.phase === 'ingame' ||
    snap.phase === 'replay'
  )
}

/** `D2Client.dll 0x6FAF360A` / `0x6FB5CB3C`: mid-game connection lost error code (`string #5357`). */
export const DISCONNECT_ERROR_INTERRUPTED_CODE_113C = 7
/** `D2Client.dll 0x6FAF3578`: fallback error code when `errorCode < 0` or `>= 29` (`string #5372`). */
export const DISCONNECT_ERROR_FALLBACK_CODE_113C = 9
/** `D2Client.dll 0x6FAF358B`: disconnect-error overlay duration `[0x6FBCC3D0] = 0x258` frames. */
export const DISCONNECT_ERROR_FRAMES_113C = 600

/**
 * Thrown by `OnlineSession` operations once the Battle.net session is gone. The loss itself has
 * already been handled centrally (connections disposed, `onSessionLost` notified), so UI callers
 * must not show it as an operation error on the current screen.
 */
export class SessionLostError extends Error {
  override readonly name = 'SessionLostError'
  constructor(readonly event: OnlineSessionLostEvent) {
    super(event.reason)
  }
}

/**
 * 1.13c tbl string for a session loss (ENG: the frontend bitmap fonts are byte glyphs):
 * - `string#5352` "Your connection to Battle.net has been lost."
 * - `string#5357` "Your connection has been interrupted" (realm / game server)
 * - `string#5349` "Timed out waiting for response."
 * - `string#5353` "Battle.net is not responding. Please try connecting again in a few minutes."
 * - `patchstring#1066` "Diablo II was unable to connect to the realm server. ..."
 * - `string#5351` "Lost Connection to battle.net."
 * Returns `null` when no 1.13c string matches; the technical reason is then shown alone.
 */
export function sessionLostTblKey(
  session: OnlineSessionLostSource,
  cause: OnlineSessionLostCause,
): string | null {
  if (session === 'client' || cause === 'local') return null
  switch (cause) {
    case 'timeout':
      return 'string#5349'
    case 'not_connected':
      return 'string#5351'
    case 'connect_failed':
      return session === 'bncs' ? 'string#5353' : session === 'mcp' ? 'patchstring#1066' : null
    case 'closed':
    case 'error':
      return session === 'bncs' ? 'string#5352' : 'string#5357'
  }
}

export function formatSessionLostReason(
  session: OnlineSessionLostSource,
  cause: OnlineSessionLostCause,
  technical: string,
): string {
  const key = sessionLostTblKey(session, cause)
  if (key === null) return technical
  const text = requireTbl(key, 'ENG').replace(/\s+/g, ' ').trim()
  return technical ? `${text} (${technical})` : text
}

export function restoreWhisperTargetsToWorld(ctx: SessionContext): void {
  if (ctx.lastIncomingWhisperTargetValue) {
    ctx.world.recordIncomingWhisperTarget(ctx.lastIncomingWhisperTargetValue)
  }
  if (ctx.lastOutgoingWhisperTargetValue) {
    ctx.world.recordOutgoingWhisperTarget(ctx.lastOutgoingWhisperTargetValue)
  }
}

  /**
   * 1.13c game-init reset shared by every game entry (`enterGame` online, standalone `attachGameServer`
   * for Single Player / replay): clears the client world and every per-game client subsystem while the
   * selected character's name and class survive.
   */
export function resetSessionForGameInit(ctx: SessionContext): void {
  const savedName = ctx.world.self.name
  const savedClass = ctx.world.self.charClass
  if (ctx.world.lastIncomingWhisperTarget) {
    ctx.lastIncomingWhisperTargetValue = ctx.world.lastIncomingWhisperTarget
  }
  if (ctx.world.lastOutgoingWhisperTarget) {
    ctx.lastOutgoingWhisperTargetValue = ctx.world.lastOutgoingWhisperTarget
  }
  ctx.world.reset()
  ctx.restoreWhisperTargetsToWorld()
  ctx.worldPausedValue = false
  ctx.worldPauseStartMs = null
  ctx.worldPausedAccumMs = 0
  ctx.lastWorldRenderNowMs = null
  ctx.lastObjectLightBuildFrame = 0
  ctx.environmentValue = Environment.alloc()
  ctx.clientActLoaded = false
  ctx.pendingPreAssignHandshake = null
  ctx.activeDisconnectErrorValue = null
  ctx.weather.onGameInit()
  ctx.audioRuntime.gameInit()
  ctx.hudModel.resetTrackedMonsters()
  ctx.hudManager.disconnecting = false
  ctx.hudManager.worldPanels.resetNpcGossipRotation()
  ctx.hudManager.soundChaosDebug = false
  ctx.hudManager.resetForInitUi()
  ctx.commandMapper.resetInputState()
  ctx.commandMapper.assists.resetForNewGame()
  ctx.questFx.resetForNewGame()
  ctx.knownAreaIds.clear()
  ctx.lastSyncedAreaId = 0
  ctx.appliedPersistedPlayersForGame = false
  ctx.c2sDedupe.reset()
  ctx.world.self.name = savedName
  ctx.world.self.charClass = savedClass
  ctx.syncAudioSkillPacks()
  ctx.predictor.setPosition(0, 0)
  ctx.interpolator.clear()
  ctx.hudModel.syncFromWorld()
}

export async function leaveSessionGame(
  ctx: SessionContext,
  afterGameClosed?: () => void,
): Promise<void> {
  const classicAfterClosed = ctx.prepareClassicEndgameCompletionOnLeave()
  const combinedAfterClosed =
    afterGameClosed || classicAfterClosed
      ? () => {
          classicAfterClosed?.()
          afterGameClosed?.()
        }
      : undefined
  const flow = ctx.flow
  const adapter = ctx.gameAdapter
  ctx.leavingAdapter = adapter
  ctx.releaseActiveCharLease()
  ctx.detachGameServerListeners()
  ctx.hudManager.disconnecting = true
  if (ctx.hudManager.chatInputOpen) {
    ctx.hudManager.chatInputOpen = false
    ctx.hudManager.chatInputText = ''
    ctx.hudManager.onCloseChatInput?.()
  }
  ctx.hudModel.closeAllPanels()
  ctx.hudManager.closeAllPanels()
  ctx.minimap?.closeSinglePlayerMapSession113c()
  // 1.13c D2Client 0x6FB70250 -> 0x6FB7035A (UI_ShutdownOnGameLeave): persist "Always Run" pref across sessions.
  try {
    ctx.settingsStore.set({ alwaysRun: Boolean(ctx.hudManager.isRunning) })
  } catch {
    // Ignore storage persistence errors on leave
  }
  try {
    if (flow && flow.state === 'ingame') {
      try {
        await flow.leaveToLobby()
      } catch {
        // Ignore close errors on leave
      }
    } else if (adapter) {
      try {
        const legacyAdapter: GameServerAdapter & { readonly disconnect?: () => void } = adapter
        if (typeof adapter.close === 'function') {
          await adapter.close()
        } else if (typeof adapter.leave === 'function') {
          adapter.leave()
        } else if (typeof legacyAdapter.disconnect === 'function') {
          legacyAdapter.disconnect()
        }
      } catch {
        // Ignore close errors on leave
      }
    }
  } finally {
    if (ctx.leavingAdapter === adapter) ctx.leavingAdapter = null
  }
  ctx.gameAdapter = null
  ctx.activeGameNameValue = null
  ctx.lastSyncedAreaId = 0
  ctx.appliedPersistedPlayersForGame = false
  ctx.c2sDedupe.reset()
  let afterGameClosedError: unknown = null
  try {
    combinedAfterClosed?.()
  } catch (err) {
    afterGameClosedError = err
  }
  if (!flow) ctx.localProgressionWriter = null
  ctx.clearActiveGameWorldState()
  // `leaveToLobby` reports a BNCS/MCP loss deferred during the game; that already ended the session.
  if (flow && ctx.sessionLostFor(flow)) return
  ctx.setPhase(flow ? 'lobby' : 'idle')
  if (flow && ctx.flow === flow) {
    void ctx.enterLobbyChat(flow).catch(() => {})
  }
  if (afterGameClosedError !== null) throw afterGameClosedError
}

  /**
   * Release all in-game units, ground items, missiles, motion states, collision caches, and HUD
   * world overlays when exiting a game or losing the session, while preserving selected character
   * identity (`name`, `charClass`, `difficulty`) for lobby/victory screens.
   */
export function clearActiveGameWorldState(ctx: SessionContext): void {
  const savedName = ctx.world.self.name
  const savedClass = ctx.world.self.charClass
  const savedDifficulty = ctx.world.difficulty
  if (ctx.world.lastIncomingWhisperTarget) {
    ctx.lastIncomingWhisperTargetValue = ctx.world.lastIncomingWhisperTarget
  }
  if (ctx.world.lastOutgoingWhisperTarget) {
    ctx.lastOutgoingWhisperTargetValue = ctx.world.lastOutgoingWhisperTarget
  }
  ctx.minimap?.closeSinglePlayerMapSession113c()
  ctx.world.reset()
  ctx.restoreWhisperTargetsToWorld()
  ctx.clientActLoaded = false
  ctx.pendingPreAssignHandshake = null
  ctx.world.self.name = savedName
  ctx.world.self.charClass = savedClass
  ctx.world.difficulty = savedDifficulty
  // 1.13c D2Client 0x6FB6F850: re-apply persisted user prefs after world.reset() so multi-game reuse stays synced.
  const persistedPrefs = ctx.settingsStore.get()
  if (typeof persistedPrefs.alwaysRun === 'boolean') {
    ctx.hudManager.isRunning = persistedPrefs.alwaysRun
    ctx.world.self.runMode = persistedPrefs.alwaysRun
  }
  if (typeof persistedPrefs.popupHirelingDisabled === 'boolean') {
    ctx.world.popupHirelingDisabled = persistedPrefs.popupHirelingDisabled
  }
  if (typeof persistedPrefs.showHpText === 'boolean' || typeof persistedPrefs.showMpText === 'boolean') {
    ctx.hudManager.globes.restorePersistedTextPins113c({
      ...(typeof persistedPrefs.showHpText === 'boolean' ? { showHpText: persistedPrefs.showHpText } : {}),
      ...(typeof persistedPrefs.showMpText === 'boolean' ? { showMpText: persistedPrefs.showMpText } : {}),
    })
  }
  ctx.predictor.setPosition(0, 0)
  ctx.interpolator.clear()
  ctx.knownAreaIds.clear()
  ctx.cachedCollisionView = null
  ctx.cachedCollisionViewAreaId = -1
  ctx.cachedCollisionViewSubX = Number.NaN
  ctx.cachedCollisionViewSubY = Number.NaN
  ctx.cachedCollisionRevealedAreas = null
  ctx.prefetchedGateForAreaId = -1
  ctx.hudManager.groundItemLabelBoxes = []
  ctx.hudManager.groundItemBeams = []
  ctx.hudManager.hoveredNpcLabel = null
  ctx.hudManager.overheadSpeechBubbles = []
  ctx.hudManager.targetMonster = null
  ctx.hudModel.resetTrackedMonsters()
  ctx.hudManager.worldPanels.resetNpcGossipRotation()
  ctx.hudManager.soundChaosDebug = false
  ctx.hudManager.resetVitalSmoothers()
}

/** The handled loss if it ended `flow`'s lifecycle. */
export function sessionLostFor(
  ctx: SessionContext,
  flow: D2OnlineFlow,
): SessionLostErrorLike | null {
  return ctx.sessionLostValue && ctx.lostFlow === flow ? ctx.sessionLostValue : null
}

/**
 * Single place where a session ends. Idempotent per session lifecycle.
 */
export function handleSessionLost(
  ctx: SessionContext,
  input: {
    readonly session: OnlineSessionLostSource
    readonly cause: OnlineSessionLostCause
    readonly technical: string
    readonly reason?: string | undefined
  },
): SessionLostErrorLike {
  // D2Client.dll 0x6FAF355A (`SetDisconnectError`): suppress D2GS disconnect loss when Classic
  // endgame (`[0x6FBCC388] != 0`) or Expansion completion (`[0x6FBCC3B0] != 0`) is armed.
  if (
    input.session === 'd2gs' &&
    (ctx.world.questLog.classicEndgameTitleFlag || ctx.pendingGameCompletionValue !== null)
  ) {
    void ctx.leaveGame()
    return new SessionLostError({
      reason: input.reason ?? input.technical,
      session: input.session,
      cause: input.cause,
      technical: input.technical,
    })
  }
  if (ctx.sessionLostValue) return ctx.sessionLostValue
  ctx.activeDisconnectErrorValue = null
  ctx.releaseActiveCharLease()
  const event: OnlineSessionLostEvent = {
    reason: input.reason ?? formatSessionLostReason(input.session, input.cause, input.technical),
    session: input.session,
    cause: input.cause,
    technical: input.technical,
  }
  const error = new SessionLostError(event)
  ctx.sessionLostValue = error
  ctx.lostFlow = ctx.flow

  if (input.session === 'd2gs' && input.cause === 'error') {
    recordD2gsErrorDisconnect(ctx, input.technical)
  }

  ctx.detachGameServerListeners()
  const adapter = ctx.gameAdapter
  ctx.gameAdapter = null
  ctx.localProgressionWriter = null
  ctx.localCharacterContext = null
  ctx.activeGameNameValue = null
  ctx.lastSyncedAreaId = 0
  if (adapter && !ctx.flow) {
    // No flow owns this adapter (standalone attach), so release its connection here.
    try {
      adapter.leave()
    } catch {
      // Already closed.
    }
  }
  ctx.pendingFlowClose = ctx.closeFlowQuietly()
  ctx.hudManager.disconnecting = true
  if (ctx.hudManager.chatInputOpen) {
    ctx.hudManager.chatInputOpen = false
    ctx.hudManager.chatInputText = ''
    ctx.hudManager.onCloseChatInput?.()
  }
  ctx.hudModel.closeAllPanels()
  ctx.hudManager.closeAllPanels()
  if (ctx.minimap) ctx.minimap.visible = false
  ctx.minimap?.closeSinglePlayerMapSession113c()
  // 1.13c D2Client 0x6FB70250 -> 0x6FB7035A (UI_ShutdownOnGameLeave): persist "Always Run" pref across sessions.
  try {
    ctx.settingsStore.set({ alwaysRun: Boolean(ctx.hudManager.isRunning) })
  } catch {
    // Ignore storage persistence errors on leave
  }
  ctx.clearActiveGameWorldState()

  ctx.disconnectReasonValue = event.reason
  ctx.setPhase('disconnected')
  for (const listener of [...ctx.sessionLostListeners]) {
    listener(event)
  }
  for (const listener of [...ctx.disconnectListeners]) {
    listener(event.reason)
  }
  return error
}

  /**
   * Port of `D2Client.dll 0x6FAF3550` (`SetDisconnectError`):
   * guards against an active disconnect error or armed Classic/Expansion endgame, clamps
   * `errorCode` (`< 0` or `>= 29`) to `9`, closes cancelable UI including the automap
   * (`CloseCancelableUI(1, 0)`), exits the game while keeping BNCS/MCP alive, and emits the
   * 600-frame (`0x258`) disconnect overlay event before moving to `lobby`.
   */
export function handleGameDisconnectError(
  ctx: SessionContext,
  input: {
    readonly errorCode: number
    readonly cause: OnlineSessionLostCause
    readonly technical: string
  },
): GameDisconnectErrorEvent | null {
  if (ctx.sessionLostValue || ctx.activeDisconnectErrorValue !== null) return null
  if (ctx.world.questLog.classicEndgameTitleFlag || ctx.pendingGameCompletionValue !== null) {
    void ctx.leaveGame()
    return null
  }
  const rawCode =
    Number.isInteger(input.errorCode) && input.errorCode >= 0 && input.errorCode < 29
      ? input.errorCode
      : DISCONNECT_ERROR_FALLBACK_CODE_113C
  const selectedChar =
    ctx.selectedCharValue !== null
      ? ctx.charactersValue.find((c) => c.name === ctx.selectedCharValue)
      : undefined
  const expansion = selectedChar ? selectedChar.expansion : Boolean(ctx.world.expansion)
  const resolved = resolveD2ClientErrorCode113c(rawCode, { expansion })
  const message = getTblLang() === 'ENG' ? resolved.messageEn : resolved.messageZh

  if (input.cause === 'error') {
    recordD2gsErrorDisconnect(ctx, input.technical, resolved.errorCode)
  }

  ctx.releaseActiveCharLease()
  ctx.detachGameServerListeners()
  const flow = ctx.flow
  const adapter = ctx.gameAdapter
  ctx.gameAdapter = null
  ctx.activeGameNameValue = null
  ctx.lastSyncedAreaId = 0
  ctx.appliedPersistedPlayersForGame = false
  ctx.c2sDedupe.reset()

  // CloseCancelableUI(1, 0) (`0x6fb6e350`): close chat, all HUD panels, and automap.
  ctx.hudManager.disconnecting = true
  if (ctx.hudManager.chatInputOpen) {
    ctx.hudManager.chatInputOpen = false
    ctx.hudManager.chatInputText = ''
    ctx.hudManager.onCloseChatInput?.()
  }
  ctx.hudModel.closeAllPanels()
  ctx.hudManager.closeAllPanels()
  if (ctx.minimap) ctx.minimap.visible = false
  ctx.minimap?.closeSinglePlayerMapSession113c()
  try {
    ctx.settingsStore.set({ alwaysRun: Boolean(ctx.hudManager.isRunning) })
  } catch {
    // Ignore storage persistence errors on leave
  }
  if (flow && flow.state === 'ingame') {
    ctx.leavingAdapter = adapter
    void flow
      .leaveToLobby()
      .catch(() => {
        // Ignore close errors while leaving a disconnected game
      })
      .finally(() => {
        if (ctx.leavingAdapter === adapter) ctx.leavingAdapter = null
      })
  } else if (adapter && !flow) {
    try {
      adapter.leave()
    } catch {
      // Already closed.
    }
  }
  ctx.clearActiveGameWorldState()

  const returnToLobby = flow !== null && flow.state !== 'closed'
  const event: GameDisconnectErrorEvent = {
    errorCode: resolved.errorCode,
    stringId: resolved.stringId,
    message,
    remainingFrames: DISCONNECT_ERROR_FRAMES_113C,
    returnToLobby,
  }
  ctx.activeDisconnectErrorValue = event
  ctx.disconnectReasonValue = message
  for (const listener of [...ctx.gameDisconnectErrorListeners]) {
    listener(event)
  }
  ctx.setPhase(returnToLobby ? 'lobby' : 'idle')
  return event
}

function recordD2gsErrorDisconnect(
  ctx: SessionContext,
  technical: string,
  errorCode?: number,
): void {
  const recentS2c = ctx.packetTap.recentGameS2cPackets(64)
  const recentSummary = ctx.packetTap.formatRecentGameS2cSummary(64)
  const codeTag = errorCode !== undefined ? ` (code=${errorCode})` : ''
  console.error(
    `[OnlineSession] Unexpected D2GS error disconnect${codeTag}: ${technical}; areaId=${ctx.world.areaId}, act=${ctx.world.act}; recentS2C(${recentS2c.length})=[${recentSummary}]`,
  )
  ctx.commandMapper.assists.journal?.('d2gs-error-disconnect', {
    technical,
    areaId: ctx.world.areaId,
    act: ctx.world.act,
    recentS2cCount: recentS2c.length,
    recentS2c: recentS2c.map((p) => ({
      seq: p.seq,
      op: `0x${p.packetId.toString(16).padStart(2, '0')}`,
      len: p.len,
      hex: p.hex,
    })),
  })
}

/** The game ended for a client-side reason (bad server data, send failure, GameLogout). */
export function handleUnexpectedDisconnect(
  ctx: SessionContext,
  reason: string,
  cause: Extract<OnlineSessionLostCause, 'error' | 'closed'> = 'error',
  useTbl = false,
  errorCode?: number,
): void {
  // D2Client.dll 0x6FAF355A (`SetDisconnectError`): suppress disconnect error alerts when
  // Classic endgame (`[0x6FBCC388]`) or Expansion completion (`[0x6FBCC3B0]`) is active.
  if (ctx.world.questLog.classicEndgameTitleFlag || ctx.pendingGameCompletionValue !== null) {
    void ctx.leaveGame()
    return
  }
  if (ctx.flow !== null && ctx.flow.state !== 'closed') {
    ctx.handleGameDisconnectError({
      errorCode: errorCode ?? DISCONNECT_ERROR_INTERRUPTED_CODE_113C,
      cause,
      technical: reason,
    })
    return
  }
  ctx.handleSessionLost({
    session: 'd2gs',
    cause,
    technical: reason,
    ...(useTbl ? {} : { reason }),
  })
}

export function detachGameServerListeners(ctx: SessionContext): void {
  ctx.unsubGameEvent?.()
  ctx.unsubGameEvent = null
  ctx.unsubGameBatch?.()
  ctx.unsubGameBatch = null
  while (ctx.adapterBatchDepth > 0) {
    ctx.adapterBatchDepth -= 1
    ctx.endHudSyncBatch()
  }
  ctx.unsubGameClose?.()
  ctx.unsubGameClose = null
  ctx.unsubGameControl?.()
  ctx.unsubGameControl = null
  ctx.flushPendingHudSync()
  ctx.worldPausedValue = false
  ctx.worldPauseStartMs = null
  ctx.worldPausedAccumMs = 0
  ctx.lastWorldRenderNowMs = null
}

/** Detach from and close the current flow (which closes every BNCS/MCP/D2GS connection it owns). */
export async function closeFlowQuietly(ctx: SessionContext): Promise<void> {
  ctx.unsubFlowState?.()
  ctx.unsubFlowState = null
  ctx.unsubFlowLost?.()
  ctx.unsubFlowLost = null
  ctx.unsubFlowGameDisconnected?.()
  ctx.unsubFlowGameDisconnected = null
  ctx.unsubFlowChat?.()
  ctx.unsubFlowChat = null
  if (ctx.flow) {
    const current = ctx.flow
    ctx.flow = null
    try {
      await current.close()
    } catch {
      // Ignore close errors
    }
  }
}

export function acquireOrRefreshActiveCharLease(ctx: SessionContext, gameName: string): void {
  const charName = ctx.selectedCharValue || ctx.world.self.name
  const host = ctx.loginHostValue || ctx.defaultHost
  if (!charName || !ctx.leaseStorage) return
  ctx.activeLeaseHost = host
  ctx.activeLeaseChar = charName
  ctx.activeLeaseGame = gameName
  writeActiveCharacterLease(ctx.leaseStorage, {
    tabId: ctx.tabId,
    host,
    accountName: ctx.usernameValue,
    charName,
    gameName,
    updatedAt: Date.now(),
  })
  if (ctx.leaseHeartbeatTimer === null) {
    const timer = setInterval(() => {
      if (
        (ctx.phaseValue === 'entering-game' || ctx.phaseValue === 'ingame') &&
        ctx.activeLeaseHost &&
        ctx.activeLeaseChar
      ) {
        writeActiveCharacterLease(ctx.leaseStorage, {
          tabId: ctx.tabId,
          host: ctx.activeLeaseHost,
          accountName: ctx.usernameValue,
          charName: ctx.activeLeaseChar,
          gameName: ctx.activeLeaseGame ?? ctx.activeGameNameValue ?? '',
          updatedAt: Date.now(),
        })
      } else {
        ctx.releaseActiveCharLease()
      }
    }, ACTIVE_CHAR_LEASE_HEARTBEAT_MS)
    ;(timer as { unref?: () => void }).unref?.()
    ctx.leaseHeartbeatTimer = timer
  }
}

export function releaseActiveCharLease(ctx: SessionContext): void {
  if (ctx.leaseHeartbeatTimer !== null) {
    clearInterval(ctx.leaseHeartbeatTimer)
    ctx.leaseHeartbeatTimer = null
  }
  const host = ctx.activeLeaseHost ?? ctx.loginHostValue ?? ctx.defaultHost
  const charName = ctx.activeLeaseChar ?? ctx.selectedCharValue ?? ctx.world.self.name
  ctx.activeLeaseHost = null
  ctx.activeLeaseChar = null
  ctx.activeLeaseGame = null
  if (charName && ctx.leaseStorage) {
    releaseActiveCharacterLease(ctx.leaseStorage, host, charName, ctx.tabId)
  }
}

export function setSessionPhase(ctx: SessionContext, next: OnlineSessionPhase): void {
  const prev = ctx.phaseValue
  if (
    (prev === 'ingame' || prev === 'entering-game') &&
    next !== 'ingame' &&
    next !== 'entering-game'
  ) {
    ctx.releaseActiveCharLease()
  }
  if (
    (prev === 'ingame' || prev === 'replay' || prev === 'entering-game') &&
    next !== 'ingame' &&
    next !== 'replay' &&
    next !== 'entering-game'
  ) {
    ctx.audioRuntime.gameExit()
  }
  ctx.phaseValue = next
  ctx.emitState()
}

export function destroySession(ctx: SessionContext): void {
  ctx.releaseActiveCharLease()
  ctx.unsubPageUnload?.()
  ctx.unsubPageUnload = null
  ctx.unsubQueuedUnitPacketDrain?.()
  ctx.unsubQueuedUnitPacketDrain = null
  ctx.audioRuntime.gameExit()
  ctx.detachGameServerListeners()
  void ctx.closeFlowQuietly()
  ctx.unsubSettings?.()
  ctx.unsubSettings = null
  ctx.hudModel.dispose()
}
