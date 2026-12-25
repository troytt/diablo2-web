/**
 * Session Server Event Processor, Outbound Command Forwarding, & World SFX Queue Draining
 * (`src/client/session/session-event-processor.ts`).
 *
 * Extracted from `src/client/session/online-session.ts` (Phase 3 — Step 3.5, Refs #985).
 * Strict import boundary: imports only from `src/netproto/index.ts` (never `bncs/mcp/d2gs/crypto`).
 */

import {
  ClickButtonId,
  getLocalLobbyProvider,
  resolveD2gs0xB4ErrorInfo113c,
  unitTypeFromId,
  unitTypeToId,
  type ClientCommand,
  type GameServerAdapter,
  type ServerEvent,
  type UnitType,
  type UnitTypeId,
} from '../../netproto/index.ts'
import {
  extractBncsReplyTarget113c,
  extractPlayersCommandCount,
  isLocalPlayersAllowed113c,
  isWhisperTargetInGameRoster113c,
  parseInGameChatInput,
  playersSetChatText113c,
  resolveChatTblIndex,
  sanitizePrintableText113c,
} from '../../common/chat/chat-113c.ts'
import { Environment } from '../../common/world/environment.ts'
import { OBJECTS_TXT_113C } from '../../common/world/objects-txt-113c.ts'
import type { AudioRuntime113c } from '../audio/audio-runtime-113c.ts'
import { periodOfDayToSoundEnvironTod113c } from '../audio/sound-environ-113c.ts'
import { unitSoundPosition113c } from '../audio/sound-records-113c.ts'
import type { AutomapView } from '../automap/automap-view.ts'
import { getTblLang } from '../i18n/lang.ts'
import { isSkillsTxtRow113c, isWithinNpcInteractTether113c } from '../input/click-rules-113c.ts'
import type { CameraLike, CommandMapper } from '../input/command-mapper.ts'
import {
  LOAD_ACT_NO_CATCH_UP_MS,
  LOCAL_REASSIGN_NO_CATCH_UP_MS,
  type LogicClock,
} from '../loop/logic-clock.ts'
import type { LevelRoomView, LevelView } from '../map/level-view.ts'
import type { MapService } from '../map/map-service.ts'
import type { RemoteEntityInterpolator } from '../motion/interpolate.ts'
import type { LocalMovementPredictor, ServerPositionSource } from '../motion/predictor.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type { Minimap } from '../ui/minimap.ts'
import { UI_113C, uiPolicy113c } from '../ui/ui-policy-113c.ts'
import type { HudModel } from '../ui-model/hud-model.ts'
import {
  localReassignWeatherArg113c,
  unitSkillEventForcesLightning113c,
  type WeatherController,
} from '../weather/weather-controller.ts'
import type { ChatLogEntry, ClientWorld } from '../world/client-world.ts'
import { ENV_EFFECT_OBJECTS, type EnvEffectController } from '../world/env-effect.ts'
import { objectLitForMode, setObjectLight } from '../world/object-light.ts'
import { DEN_OF_EVIL_LEVEL_ID, type QuestFxLight } from '../world/quest-fx-light.ts'
import { buildEndgameQuestHudSyncState113c } from '../world/quest-log-state.ts'
import type { C2sIdenticalPacketDedupe113c } from './c2s-identical-dedupe-113c.ts'
import {
  CINEMATIC_COUNT_113C,
  CINEMATIC_GAME_COMPLETE_113C,
} from './game-completion-113c.ts'
import type { OnlineSessionLostCause, OnlineSessionPhase } from './online-session.ts'
import { classifyClientCommand, type OutboundRateLimiter } from './rate-limiter.ts'

function syncHostEndgameQuestState113c(host: SessionEventProcessorHost): void {
  const diabloId = host.world.questLog.diabloDeathUnitId
  const diabloUnit = diabloId !== -1 ? host.world.getUnit('monster', diabloId) : undefined
  const diabloMode =
    diabloUnit !== undefined && (diabloUnit.flags & 0x200000) === 0 ? diabloUnit.mode : null
  host.hudManager.syncEndgameQuestState113c?.(
    buildEndgameQuestHudSyncState113c(host.world.questLog, diabloMode),
  )
}

export interface SessionEventProcessorHost {
  readonly world: ClientWorld
  readonly hudManager: HudManager
  readonly hudModel: HudModel
  readonly camera: CameraLike
  readonly mapService: MapService | null
  readonly automapView: AutomapView
  readonly minimap?: Minimap | null | undefined
  readonly predictor: LocalMovementPredictor
  readonly interpolator: RemoteEntityInterpolator
  readonly rateLimiter: OutboundRateLimiter
  readonly commandMapper: CommandMapper
  readonly logicClock: LogicClock
  readonly weather: WeatherController
  readonly worldPaused?: boolean | undefined
  readonly audioRuntime: AudioRuntime113c
  levelView?: LevelView | null | undefined
  phaseValue: OnlineSessionPhase
  environmentValue: Environment
  clientActLoaded: boolean
  /**
   * Pending pre-assign `S2C 0x0B` received while `world.loading === true` before the matching `0x59`
   * (bridges local `D2gsKernelBridge113c` emitting `0x0B` ahead of `0x59` while keeping `ClientWorld.apply(0x0B)`
   * strictly loyal to `D2Client.dll 0x6fb5d6e0`).
   */
  pendingPreAssignHandshake?: Extract<ServerEvent, { type: 'UnitAssign' }> | null | undefined
  readonly envEffects: EnvEffectController
  readonly questFx: QuestFxLight
  readonly knownAreaIds: Set<number>
  prefetchedGateForAreaId: number
  lastSyncedAreaId: number
  pingMsValue: number
  readonly flow?: unknown | null | undefined
  gameAdapter: GameServerAdapter | null
  readonly outboundCommandsLog: ClientCommand[]
  readonly c2sDedupe: C2sIdenticalPacketDedupe113c
  readonly chatInputHistory: string[]
  chatInputHistoryIndex: number
  persistedPlayersCount: number | null
  appliedPersistedPlayersForGame: boolean
  readonly eventListeners: Set<(ev: ServerEvent) => void>
  readonly chatListeners: Set<(entry: ChatLogEntry) => void>
  setPhase(next: OnlineSessionPhase): void
  dispatchCommand(cmd: ClientCommand | Record<string, any>, nowMs?: number): boolean
  sendCommand(cmd: ClientCommand | Record<string, any>, nowMs?: number): boolean
  sendBncsChatCommand(command: string): boolean
  forwardCommandToAdapter(cmd: ClientCommand, nowMs?: number): void
  completeGame(): void
  leaveGame?(afterGameClosed?: () => void): Promise<void> | void
  handleUnexpectedDisconnect(
    reason: string,
    cause?: Extract<OnlineSessionLostCause, 'error' | 'closed'>,
    useTbl?: boolean,
    errorCode?: number,
  ): void
  verifyLocalPlayerPosition(x: number, y: number, source: ServerPositionSource): void
  prefetchGateNeighbourLevels(view: LevelView): void
  pruneMissingInterpolatorEntities(): void
  resolveReassignWeatherArg(ev: Extract<ServerEvent, { type: 'UnitReassign' }>): 0 | 1 | null
  unitKnownByRawType(rawUnitType: number, id: number): boolean
  syncActiveAreaFromPlayerPosition(options?: { readonly emitHudSync?: boolean }): LevelView | null
  runStateSetFunctions(ev: Extract<ServerEvent, { type: 'StateSet' }>): void
  findStoneAlphaNearLocalPlayer(): { readonly x: number; readonly y: number } | null
  spawnHoradricStaffIfOrificeNear(): void
  spawnHellforgeShowIfForgeNear(): void
  spawnTaintedSunShowIfAltarNear(): void
  spawnAnyaRescueShowIfAnyaNear(): void
  startNihlathakShowIfNear(): void
  spawnDiabloAppearsIfInChaosSanctuary(): void
  isSubTileInTown(subX: number, subY: number): boolean
  isSinglePlayerSession?(): boolean
  onClassicEndgameTriggered?(): void
  /** `D2Client.dll 0x6FB5C530` (`SaveCharacterD2S`): invoked when a valid `.d2s` finishes reassembling via S2C `0xB3`. */
  onCompletedSaveD2s?(bytes: Uint8Array, flagsWord: number): void
  syncAudioSkillPacks(): void
  drainWorldSoundRequests(): void
  resolveTargetUnitWorldPos(
    unitType: UnitType,
    unitId: number,
  ): { readonly x: number; readonly y: number } | null
}

/**
 * The weather arg 0x6fb57e20 passes for an S2C `0x15`, read before `ClientWorld` applies it;
 * `null` when there is no weather call: the unit is not the local player `[0x6fbcbbfc]` (none
 * before S2C 0x59), or it is dead (see `localReassignWeatherArg113c`).
 *
 * UNVERIFIED: the used skill is the port's current cast (`castState`). Vanilla reads
 * `pSkills->pUsedSkill`; when the client clears that pointer was not recovered (D2Game clears its
 * copy when a player mode without a skill starts).
 */
export function resolveReassignWeatherArg(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { type: 'UnitReassign' }>,
): 0 | 1 | null {
  const selfId = host.world.selfId
  if (unitTypeToId(ev.unitType) !== 0 || selfId === 0 || ev.id !== selfId) return null
  const unit = host.world.getUnit(ev.unitType, ev.id)
  return localReassignWeatherArg113c({
    snap: ev.snap,
    dead: host.world.isSelfDead || unit?.dead === true,
    mode: unit?.mode ?? host.world.self.mode,
    usedSkillId: (unit?.castState ?? host.world.self.castState)?.skillId,
  })
}

/**
 * Whether the client knows the unit a packet names by its raw type byte and id (the unit lookup
 * 0x6fb54e20). Vanilla has no range check on the type: the 0xA3 handler takes the hash bucket at
 * `0x6fbba608 + type·0x200` (0x6fb5efc0..0x6fb5efc6, 0x6fb5efe9..0x6fb5efef), so a type above 5 reads
 * past the six-type table. What it finds there is UNVERIFIED; the port treats such a type as unknown.
 */
export function unitKnownByRawType(
  host: SessionEventProcessorHost,
  rawUnitType: number,
  id: number,
): boolean {
  if (!Number.isInteger(rawUnitType) || rawUnitType < 0 || rawUnitType > 5) return false
  return host.world.getUnit(rawUnitType as UnitTypeId, id) !== undefined
}

function syncPersistedPlayersXToLocalServer(
  host: Pick<SessionEventProcessorHost, 'gameAdapter'>,
  count: number,
  _isInitialAttach = false,
): void {
  getLocalLobbyProvider()?.setPersistedPlayersX?.(count)
  const adapter = host.gameAdapter as {
    getPlayersX?: () => number
    setPlayersX?: (n: number) => number
  } | null
  if (!adapter) return
  if (typeof adapter.setPlayersX === 'function' && adapter.getPlayersX?.() !== count) {
    adapter.setPlayersX(count)
  }
}

function effectivePlayersGameType(
  host: Pick<SessionEventProcessorHost, 'world' | 'flow'>,
): number | undefined {
  return host.flow != null ? 3 : host.world.gameType
}

function isSessionLocalPlayersAllowed(
  host: Pick<SessionEventProcessorHost, 'world' | 'flow'>,
): boolean {
  return isLocalPlayersAllowed113c(effectivePlayersGameType(host))
}

export function dispatchSessionCommand(
  host: SessionEventProcessorHost,
  cmd: ClientCommand | Record<string, any>,
  nowMs = performance.now(),
): boolean {
  if (!cmd || typeof cmd !== 'object') return false
  const rawCmd = cmd as Record<string, any>
  const normalized: ClientCommand =
    rawCmd.type === 'PlayerMove'
      ? {
          type: 'RunToLocation',
          x: Number(rawCmd.targetX ?? rawCmd.x ?? 0),
          y: Number(rawCmd.targetY ?? rawCmd.y ?? 0),
        }
      : (cmd as ClientCommand)
  if (
    normalized.type === 'Chat' &&
    typeof normalized.text === 'string' &&
    isSessionLocalPlayersAllowed(host)
  ) {
    const playersCount = extractPlayersCommandCount(normalized.text, host.world.gameType)
    if (playersCount !== null) {
      host.persistedPlayersCount = playersCount
      host.appliedPersistedPlayersForGame = true
      getLocalLobbyProvider()?.setPersistedPlayersX?.(playersCount)
    }
  }
  const category = classifyClientCommand(normalized)
  // Non-movement commands (interaction, skill, UI) bypass generic rate limiter per 1.13c parity (#575)
  // to prevent player clicks and interactions from being silently swallowed.
  if (category !== 'movement') {
    host.forwardCommandToAdapter(normalized, nowMs)
    return true
  }
  const res = host.rateLimiter.tryAcquire(normalized, nowMs)
  if (res.allowed) {
    host.forwardCommandToAdapter(normalized, nowMs)
    return true
  }
  console.warn(
    `[OnlineSession] Outbound command throttled: ${normalized.type} (${res.reason ?? 'unknown'})`,
  )
  return false
}

export function navigateSessionChatInputHistory(
  host: SessionEventProcessorHost,
  direction: 'up' | 'down',
): string {
  if (host.chatInputHistory.length === 0) return ''
  if (direction === 'up') {
    host.chatInputHistoryIndex = Math.max(0, host.chatInputHistoryIndex - 1)
    return host.chatInputHistory[host.chatInputHistoryIndex] ?? ''
  }
  host.chatInputHistoryIndex = Math.min(
    host.chatInputHistory.length,
    host.chatInputHistoryIndex + 1,
  )
  if (host.chatInputHistoryIndex >= host.chatInputHistory.length) {
    return ''
  }
  return host.chatInputHistory[host.chatInputHistoryIndex] ?? ''
}

/**
 * Parse and execute an in-game chat input line (`Enter` key bar):
 * - `!text` -> `C2S 0x14` `OverheadChat` + local overhead speech bubble (`10,000 ms` TTL)
 * - `%<target> <msg>`, `/w <target> <msg>`, `/whisper <target> <msg>`, `/msg <target> <msg>` -> `C2S 0x15` (`type=0x02`)
 * - `/r <msg>`, `/reply <msg>` -> whispers `world.lastWhisperTarget`
 * - `/clear` -> clears active top-left overlay messages while preserving Message Log (`M`)
 * - `/fps` -> toggles FPS / Ping readout
 * - `/players N` -> sets player count and prints local confirmation
 * - Regular text -> `C2S 0x15` (`type=0x01`)
 */
export function submitSessionChatInput(
  host: SessionEventProcessorHost,
  rawInput: string,
  nowMs = performance.now(),
): boolean {
  const sanitized = sanitizePrintableText113c(rawInput)
  const trimmed = sanitized.trim()
  if (!trimmed) return false
  if (host.chatInputHistory[host.chatInputHistory.length - 1] !== trimmed) {
    host.chatInputHistory.push(trimmed)
    if (host.chatInputHistory.length > 32) {
      host.chatInputHistory.shift()
    }
  }
  host.chatInputHistoryIndex = host.chatInputHistory.length

  const parsed = parseInGameChatInput(
    sanitized,
    host.world.lastWhisperTarget,
    effectivePlayersGameType(host),
  )
  switch (parsed.kind) {
    case 'noop':
      return false
    case 'say':
      return host.dispatchCommand({ type: 'Chat', text: parsed.text }, nowMs)
    case 'overhead':
      return host.dispatchCommand({ type: 'OverheadChat', text: parsed.text }, nowMs)
    case 'whisper': {
      if (parsed.command !== undefined) {
        // D2Client.dll 0x6FB2060A..0x6FB20671: only a name found in the game roster (roster+0x66) is
        // whispered in game; any other name goes to Battle.net as "<command> <name> <message>".
        const rosterNames: string[] = []
        for (const member of host.world.party.values()) {
          const name = member.displayName ?? member.charName
          if (name) rosterNames.push(name)
        }
        if (!isWhisperTargetInGameRoster113c(parsed.target, rosterNames)) {
          const bncsTarget = extractBncsReplyTarget113c(parsed.target)
          if (!parsed.isReply) {
            host.world.recordOutgoingWhisperTarget(bncsTarget)
          }
          return host.sendBncsChatCommand(`${parsed.command} ${bncsTarget} ${parsed.text}`)
        }
      }
      return host.dispatchCommand(
        { type: 'Chat', text: parsed.text, whisperTo: parsed.target },
        nowMs,
      )
    }
    case 'bncs_command':
      return host.sendBncsChatCommand(parsed.command)
    case 'local_clear':
      host.world.clearActiveScreenMessages()
      host.hudModel.syncFromWorld()
      return true
    case 'local_usage':
      // D2Client.dll 0x6FB205A4..0x6FB205AC (whisper usage) and 0x6FB2078C..0x6FB20791 (/help usage):
      // chat type 4, colour 3.
      host.world.addSystemChatMessage(parsed.text, 3, nowMs)
      host.hudModel.syncFromWorld()
      return false
    case 'local_nopickup':
      host.world.noPickup = !host.world.noPickup
      return true
    case 'local_fps': {
      // D2Client.dll 0x6FB20935 -> 0x6FB0A5E0 (`/framerate`, full): unconditionally toggles
      // `[0x6FBCC2C0]` off when already visible and clears `[0x6FBCC2C8] = 0`.
      // D2Client.dll 0x6FB20837..0x6FB20855 (`/fps`, compact): switches full -> compact while
      // staying visible, and toggles off when already compact.
      const prevMode = host.hudManager.fpsMode
      if (parsed.mode === 'full') {
        host.hudManager.fpsMode = 'full'
        host.hudManager.showFps = !host.hudManager.showFps
      } else if (host.hudManager.showFps && prevMode !== 'full') {
        host.hudManager.showFps = false
      } else {
        host.hudManager.fpsMode = 'compact'
        host.hudManager.showFps = true
      }
      return true
    }
    case 'local_soundchaosdebug':
      // D2Client.dll 0x6FB20ADB -> 0x6FB38D00 (bare `soundchaosdebug` with no leading slash).
      if (host.hudManager.onSoundChaosDebug) {
        host.hudManager.onSoundChaosDebug()
      } else {
        host.hudManager.soundChaosDebug = !host.hudManager.soundChaosDebug
      }
      return true
    case 'local_players': {
      if (parsed.valid && parsed.count !== null) {
        host.persistedPlayersCount = parsed.count
        host.appliedPersistedPlayersForGame = true
        getLocalLobbyProvider()?.setPersistedPlayersX?.(parsed.count)
        // D2Client.dll 0x6FB20A94..0x6FB20B75: `/players N` sends a single C2S 0x15 chat packet
        // (`"players set to %d"`); the server echoes S2C 0x26 once (do not double-emit locally).
        host.dispatchCommand({ type: 'Chat', text: playersSetChatText113c(parsed.count) }, nowMs)
        host.hudModel.syncFromWorld()
        return true
      }
      host.world.addSystemChatMessage('Usage: /players 1-8', 1, nowMs)
      host.hudModel.syncFromWorld()
      return false
    }
    case 'local_error': {
      const lang = getTblLang()
      const errMsg =
        parsed.errorKey === 'noReplyTarget'
          ? (resolveChatTblIndex(0x0f8a, lang) || 'No one has whispered you yet.')
          : parsed.errorKey === 'announceUsage'
            ? 'Usage: /ann <message>'
            : (resolveChatTblIndex(0x0f89, lang) || 'Usage: /w <name> <message>')
      host.world.addSystemChatMessage(errMsg, 1, nowMs)
      host.hudModel.syncFromWorld()
      return false
    }
  }
}

export function applyPersistedPlayersToCurrentGame(
  host: SessionEventProcessorHost,
  nowMs = performance.now(),
): boolean {
  if (!isSessionLocalPlayersAllowed(host)) {
    return false
  }
  const count = host.persistedPlayersCount
  if (count === null || count < 1 || count > 8 || host.appliedPersistedPlayersForGame) {
    return false
  }
  host.appliedPersistedPlayersForGame = true
  syncPersistedPlayersXToLocalServer(host, count, true)
  const msgText = `players set to ${count}`
  const alreadyShown = host.world.activeChatOverlayEntries.some(
    (m) => m.kind === 'system' && m.text.toLowerCase() === msgText.toLowerCase(),
  )
  if (!alreadyShown) {
    host.world.addSystemChatMessage(msgText, 0, nowMs)
  }
  host.dispatchCommand({ type: 'Chat', text: playersSetChatText113c(count) }, nowMs)
  host.hudModel.syncFromWorld()
  return true
}

/**
 * Emit a protocol-level C2S reply packet through `D2Client 0x6fac43e0` identical-packet dedupe,
 * `outboundCommandsLog`, and `gameAdapter.send` WITHOUT invoking `world.noteOutgoingCommand` or
 * mutating predictor state. Used where `world.apply(ev)` has already established the authoritative
 * v1.13c post-state (e.g. `S2C 0x77` `0x6fb09650` error-cancel preserving `panelOpen`/gold/items/state 7,
 * `0x77 0x06` gold echo, and `S2C 0x28` miss `C2S 0x30(u32(pkt[6]), id)` preserving unrelated NPC sessions).
 */
function sendWireCommandWithoutWorldNote(
  host: SessionEventProcessorHost,
  cmd: ClientCommand,
  nowMs?: number,
): boolean {
  if (!host.c2sDedupe.admitCommand(cmd, nowMs ?? performance.now())) {
    return false
  }
  host.outboundCommandsLog.push(cmd)
  if (host.outboundCommandsLog.length > 512) {
    host.outboundCommandsLog.shift()
  }
  if (host.gameAdapter && host.gameAdapter.state !== 'closed') {
    try {
      host.gameAdapter.send(cmd)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      host.handleUnexpectedDisconnect(`Failed to send command ${cmd.type}: ${msg}`, 'error', true)
      return false
    }
  }
  return true
}

export function forwardSessionCommandToAdapter(
  host: SessionEventProcessorHost,
  cmd: ClientCommand,
  nowMs?: number,
): void {
  // 1.13c D2Client 0x6fac43e0 SendPacket: drop byte-identical wire repeats inside the 50/200 ms window,
  // while still keeping local interaction state & predictor stop synchronized.
  if (!host.c2sDedupe.admitCommand(cmd, nowMs ?? performance.now())) {
    if (cmd.type === 'NpcInit' || cmd.type === 'Interact' || cmd.type === 'OperateObject') {
      const predSnap = host.predictor.getSnapshot()
      const selfX = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.x : undefined
      const selfY = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.y : undefined
      host.world.noteOutgoingCommand(cmd, nowMs, selfX, selfY)
      const selfUnit = host.world.getUnit('player', host.world.selfId || 1)
      if (selfUnit) {
        host.predictor.stop()
        host.predictor.setTargetDirection(selfUnit.targetDirection, false)
      }
      if (cmd.type === 'NpcInit') {
        host.hudModel.syncFromWorld()
      }
      host.drainWorldSoundRequests()
    }
    return
  }
  host.outboundCommandsLog.push(cmd)
  if (host.outboundCommandsLog.length > 512) {
    host.outboundCommandsLog.shift()
  }
  if (host.gameAdapter && host.gameAdapter.state !== 'closed') {
    try {
      host.gameAdapter.send(cmd)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      host.handleUnexpectedDisconnect(`Failed to send command ${cmd.type}: ${msg}`, 'error', true)
      return
    }
  }
  if (host.worldPaused === true) {
    // Authoritative room pause: skip local movement/cast/interact prediction while keeping chat notes live.
    if (cmd.type === 'Chat' || cmd.type === 'OverheadChat') {
      host.world.noteOutgoingCommand(cmd, nowMs)
    }
    return
  }
  const predSnap = host.predictor.getSnapshot()
  const selfX = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.x : undefined
  const selfY = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.y : undefined
  host.world.noteOutgoingCommand(cmd, nowMs, selfX, selfY)
  if (host.world.selfId !== 0) {
    const selfUnit = host.world.getUnit('player', host.world.selfId)
    if (selfUnit?.castState && !host.predictor.getSnapshot().moving) {
      host.predictor.setTargetDirection(selfUnit.targetDirection, false)
    }
  }
  if (
    cmd.type === 'SkillAt' ||
    cmd.type === 'SkillOn' ||
    cmd.type === 'CastLeftSkillOnLocation' ||
    cmd.type === 'CastRightSkillOnLocation' ||
    cmd.type === 'CastLeftSkillOnTarget' ||
    cmd.type === 'CastRightSkillOnTarget' ||
    cmd.type === 'Interact' ||
    cmd.type === 'OperateObject' ||
    cmd.type === 'NpcInit'
  ) {
    const isPendingMeleeChase =
      (cmd.type === 'SkillOn' ||
        cmd.type === 'CastLeftSkillOnTarget' ||
        cmd.type === 'CastRightSkillOnTarget') &&
      host.world.pendingMeleeAttack !== null
    if (isPendingMeleeChase) {
      host.commandMapper.syncPendingMeleeChasePath()
    } else {
      const selfUnit = host.world.getUnit('player', host.world.selfId || 1)
      if (selfUnit) {
        host.predictor.stop()
        host.predictor.setTargetDirection(selfUnit.targetDirection, false)
      }
    }
  }
  if (cmd.type === 'NpcCancel') {
    host.audioRuntime.stopSpeech()
  }
  if (
    cmd.type === 'NpcInit' ||
    cmd.type === 'NpcCancel' ||
    cmd.type === 'OverheadChat' ||
    cmd.type === 'Chat' ||
    (cmd.type === 'ClickButton' &&
      (cmd.buttonId === ClickButtonId.CloseStash || cmd.button === ClickButtonId.CloseStash))
  ) {
    host.hudModel.syncFromWorld()
  }
  host.drainWorldSoundRequests()
}

/**
 * Process an authoritative `ServerEvent` across `ClientWorld`, `MapService`, `AutomapView`,
 * `LocalMovementPredictor`, `RemoteEntityInterpolator`, and `HudModel`.
 */
export function handleServerEvent(host: SessionEventProcessorHost, rawEv: ServerEvent): void {
  const prevLastChatId = host.world.chatLog.at(-1)?.id ?? 0
  const evAny = rawEv as Record<string, any>
  let ev: ServerEvent = rawEv
  if (evAny.type === 'PortalOwner' || evAny.type === 'PortalInfo') {
    const portalId = Number(evAny.portalId ?? evAny.localId ?? evAny.unitId ?? 0)
    const rawArea = evAny.areaId ?? evAny.levelId
    ev = {
      type: 'Portal',
      ...(evAny.source === 0x60 || evAny.source === 0x82 ? { source: evAny.source } : {}),
      portalId,
      ownerId: evAny.ownerId,
      ownerName: evAny.ownerName,
      localId: portalId,
      remoteId: evAny.remoteId,
      ...(rawArea !== undefined ? { areaId: Number(rawArea) } : {}),
      flags: evAny.flags,
    }
  } else if (evAny.type === 'MercAssign') {
    ev = {
      type: 'Merc',
      kind: 'assign',
      ownerId: evAny.ownerId,
      mercId: evAny.mercId,
      classId: evAny.classId,
      nameId: evAny.nameId,
      ...(evAny.seed !== undefined ? { seed: evAny.seed, value: evAny.seed } : {}),
    }
  } else if (evAny.type === 'PlayerKill') {
    ev = {
      type: 'CorpseAssign',
      ownerId: Number(evAny.victimId ?? evAny.ownerId ?? host.world.selfId),
      corpseId: Number(evAny.corpseId ?? 0),
      assign: 1,
    } as unknown as ServerEvent
  } else if (
    evAny.type === 'SkillCast' &&
    (!evAny.caster || (evAny.target === undefined && evAny.targetX !== undefined))
  ) {
    ev = {
      ...evAny,
      type: 'SkillCast',
      caster: evAny.caster ?? evAny.unit ?? { unitType: evAny.unitType ?? 0, id: evAny.unitId ?? 1 },
      skill: Number(evAny.skill ?? evAny.skillId ?? 0),
      level: Number(evAny.level ?? evAny.skillLevel ?? 1),
      target:
        evAny.target ??
        (evAny.targetX !== undefined && evAny.targetY !== undefined
          ? { x: Number(evAny.targetX), y: Number(evAny.targetY) }
          : { x: 0, y: 0 }),
    } as ServerEvent
  } else if (evAny.type === 'UnitMove') {
    const uType =
      typeof evAny.unitType === 'number'
        ? unitTypeFromId(evAny.unitType)
        : (evAny.unitType ?? 'player')
    const uId = Number(evAny.id ?? evAny.unitId ?? 0)
    const hasFrom = evAny.from !== undefined || evAny.currentX !== undefined
    const from = hasFrom
      ? {
          x: Number(evAny.from?.x ?? evAny.currentX ?? 0),
          y: Number(evAny.from?.y ?? evAny.currentY ?? 0),
        }
      : undefined
    const toX = Number(evAny.to?.x ?? evAny.targetX ?? evAny.x ?? (from ? from.x : 0))
    const toY = Number(evAny.to?.y ?? evAny.targetY ?? evAny.y ?? (from ? from.y : 0))
    ev = {
      ...evAny,
      type: 'UnitMove',
      unitType: uType,
      id: uId,
      mode: evAny.mode ?? 'walk',
      ...(from ? { from } : {}),
      to: { x: toX, y: toY },
    } as ServerEvent
  }
  if (ev.type === 'LoadAct') {
    if (!Number.isInteger(ev.areaId) || ev.areaId <= 0) {
      host.handleUnexpectedDisconnect(
        `0x03 LoadAct carried no areaId (act=${String(ev.act)}): cannot build the level the server placed the player in`,
      )
      return
    }
    if (!Number.isInteger(ev.act) || ev.act < 0 || ev.act > 4 || ev.areaId > 136) {
      host.handleUnexpectedDisconnect(
        `0x03 LoadAct out of 1.13c bounds (act=${String(ev.act)}, areaId=${String(ev.areaId)}, seed=0x${(ev.mapSeed >>> 0).toString(16)}): expected act 0..4 and areaId 1..136`,
      )
      return
    }
  }
  const preMoveUnit =
    ev.type === 'UnitMove'
      ? host.world.getUnit(
          (evAny.unitType ?? ev.unitType) as UnitType,
          Number(evAny.id ?? evAny.unitId ?? 1),
        )
      : undefined
  const preMoveUnitPos =
    preMoveUnit !== undefined && (preMoveUnit.x !== 0 || preMoveUnit.y !== 0)
      ? { x: preMoveUnit.x, y: preMoveUnit.y }
      : undefined
  let preRemoveNpcCancelId: number | null = null
  let preRemoveStashClose = false
  const preRoomHideNpcId =
    ev.type === 'RoomHide' && host.world.npcInteraction.unitType !== 2
      ? host.world.npcInteraction.npcId
      : null
  const preRoomHideStashOpen =
    ev.type === 'RoomHide' &&
    Boolean(host.world.npcInteraction.stashOpen || host.hudManager.leftPanel === 'stash')
  if (ev.type === 'UnitRemove') {
    const rmTypeId = unitTypeToId(ev.unitType)
    const rmId = Number((ev as any).id ?? (ev as any).unitId ?? 0)
    if (
      rmTypeId === 1 &&
      rmId > 0 &&
      host.world.npcInteraction.unitType !== 2 &&
      host.world.npcInteraction.npcId === rmId
    ) {
      preRemoveNpcCancelId = rmId
    } else if (
      rmTypeId === 2 &&
      rmId > 0 &&
      (host.world.npcInteraction.stashOpen || host.hudManager.leftPanel === 'stash')
    ) {
      const rmObj = host.world.getUnit('object', rmId)
      if (rmObj?.classId === 267) {
        preRemoveStashClose = true
      }
    }
  }
  // Before `apply`: capture pre-reassign existence & alive status (D2Client 0x6fb5f664 / 0x6fb57e80)
  // and weather arg (0x6fb58012).
  const preReassignUnit =
    ev.type === 'UnitReassign' ? host.world.getUnit(ev.unitType, ev.id) : undefined
  const preReassignDead =
    preReassignUnit !== undefined &&
    (preReassignUnit.dead ||
      (preReassignUnit.unitType === 'player' &&
        (preReassignUnit.mode === 0 ||
          preReassignUnit.mode === 17 ||
          (host.world.selfId !== 0 &&
            preReassignUnit.id === host.world.selfId &&
            (host.world.isSelfDead || host.world.self.isDead)))) ||
      (preReassignUnit.unitType === 'monster' &&
        (preReassignUnit.mode === 0 || preReassignUnit.mode === 12)))
  const preUnitModeUnit =
    ev.type === 'UnitMode' ? host.world.getUnit(ev.unitType, Number(ev.id ?? (ev as any).unitId ?? 0)) : undefined
  const preUnitModeDead = Boolean(preUnitModeUnit?.dead)
  const reassignWeatherArg =
    ev.type === 'UnitReassign' ? host.resolveReassignWeatherArg(ev) : null
  // Before `apply`: snapshot non-monster positions for S2C 0x16 UnitPositionUpdate drift-snap detection.
  let preSync0x16Pos: Map<string, { readonly x: number; readonly y: number }> | null = null
  if (ev.type === 'ProtocolSync' && ev.opcode === 0x16 && ev.entries) {
    preSync0x16Pos = new Map()
    for (const entry of ev.entries) {
      const tid = unitTypeToId(entry.unitType)
      if (tid === 1) continue
      const u = host.world.getUnit(entry.unitType, entry.id)
      if (u) preSync0x16Pos.set(`${tid}:${entry.id}`, { x: u.x, y: u.y })
    }
  }
  // Before `apply`: D2Client 0xA7 / 0xA8 / 0xAA drop when the unit is unknown (0x6FB5DED1 / 0x6FB5DD94 / 0x6FB5DBB4).
  const stateSetUnitKnown =
    ev.type === 'StateSet' && host.world.getUnit(ev.unit.unitType, ev.unit.id) !== undefined
  const preOpenUiArtisanNpcId =
    ev.type === 'OpenUi'
      ? (host.world.awaitingArtisanConfirmNpcId ??
        (host.world.npcInteraction.activeWindow === 'imbue' ||
        host.world.npcInteraction.activeWindow === 'add_sockets' ||
        host.world.npcInteraction.activeWindow === 'personalize' ||
        host.world.npcInteraction.activeWindow === 'orifice' ||
        host.hudManager.leftPanel === 'imbue' ||
        host.hudManager.leftPanel === 'add_sockets' ||
        host.hudManager.leftPanel === 'personalize' ||
        host.hudManager.leftPanel === 'orifice'
          ? (host.world.npcInteraction.npcId ??
              (host.hudManager.worldPanels as any)?.activeNpcId ??
              ev.unitId)
          : null))
      : null
  let skipDuplicatePlayersChatApply = false
  if (
    ev.type === 'Chat' &&
    ev.kind === 'system' &&
    typeof ev.text === 'string' &&
    isSessionLocalPlayersAllowed(host)
  ) {
    const playersSetMatch = /^players set to (\d+)$/i.exec(ev.text.trim())
    if (playersSetMatch && playersSetMatch[1] !== undefined) {
      const count = parseInt(playersSetMatch[1], 10)
      if (count >= 1 && count <= 8) {
        host.persistedPlayersCount = count
        host.appliedPersistedPlayersForGame = true
        getLocalLobbyProvider()?.setPersistedPlayersX?.(count)
        const targetLower = ev.text.trim().toLowerCase()
        if (
          host.world.activeChatOverlayEntries.some(
            (m) => m.kind === 'system' && m.from === undefined && m.text.toLowerCase() === targetLower,
          )
        ) {
          skipDuplicatePlayersChatApply = true
        }
      }
    }
  }
  const wasLoadingBeforeApply = host.world.loading
  const preApplyNpcId = host.world.npcInteraction.npcId
  const preApplyPendingEclipse = host.world.questLog.pendingEclipse
  const preLifeManaSelfUnit =
    ev.type === 'LifeMana' && host.world.selfId !== 0
      ? host.world.getUnit('player', host.world.selfId)
      : undefined
  const preLifeManaDead = Boolean(
    preLifeManaSelfUnit &&
      (preLifeManaSelfUnit.dead ||
        (preLifeManaSelfUnit.flags & 0x10000) !== 0 ||
        preLifeManaSelfUnit.mode === 0 ||
        preLifeManaSelfUnit.mode === 17),
  )
  host.hudModel.suppressAutoSync = true
  try {
    if (!skipDuplicatePlayersChatApply) {
      if (
        ev.type === 'Trade' &&
        (ev.source === 0x77 || ev.source === undefined) &&
        (ev.action === 0x00 || ev.action === 0x01)
      ) {
        if (ev.action === 0x01) {
          // D2Client.dll 0x6fb0a108..0x6fb0a134: auto-reject incoming trade request when holding a cursor
          // item (#11017), pause/esc/popup dialog ([0x6fbcbc08]), or chat input ([0x6fbaad94]) is open.
          const blocked = Boolean(
            host.hudManager.chatInputOpen ||
              host.hudManager.escapeMenuOpen ||
              host.hudManager.goldDialog !== null ||
              host.hudManager.inventory?.cursorItem,
          )
          host.world.setTradeIncomingBlocked(blocked)
        }
        // D2Client.dll 0x6fb09f59..0x6fb09fc1 (0x00) / 0x6fb0a181..0x6fb0a1e1 (0x01):
        // check [0x6fbc3a68] (active NPC speech) and walk open UIs against desc[i]+0x5C (UI 0x17 trade).
        const openUis = host.hudManager.getOpenUiIds113c()
        if (host.hudManager.chatInputOpen && !openUis.includes(UI_113C.chat)) {
          openUis.push(UI_113C.chat)
        }
        const speechOpen = Boolean(host.hudManager.worldPanels?.npcSpeech)
        host.world.setPendingTradeOpenUiIds(
          openUis,
          (id) => {
            if (id === 0 || id === 19 || id === 35) return 0
            return uiPolicy113c(id, UI_113C.trade)
          },
          speechOpen,
        )
      }
      if (ev.type === 'QuestState' && (ev.kind === 'status' || ev.source === 0x5d)) {
        const openUis = host.hudManager.getOpenUiIds113c()
        if (host.hudManager.chatInputOpen && !openUis.includes(UI_113C.chat)) {
          openUis.push(UI_113C.chat)
        }
        host.world.setPendingQuestOpenUiIds(openUis, (id) => {
          if (id === 0 || id === 19 || id === 35) return 0
          return uiPolicy113c(id, UI_113C.questAlert)
        })
      }
      const prevCompletedSaveSeq = ev.type === 'SaveChunk' ? host.world.saveChunkState.completedSeq : 0
      try {
        host.world.apply(ev)
      } finally {
        host.world.setTradeIncomingBlocked(false)
        host.world.setPendingTradeOpenUiIds(null)
        host.world.setPendingQuestOpenUiIds(null)
      }
      if (ev.type === 'UnitAssign') {
        if (ev.source === 0x0b) {
          const matched = host.world.getUnit(ev.unit.unitType, ev.unit.id)
          if (matched) {
            host.pendingPreAssignHandshake = null
          } else if (
            wasLoadingBeforeApply &&
            host.world.selfId === 0 &&
            unitTypeToId(ev.unit.unitType) === 0
          ) {
            host.pendingPreAssignHandshake = ev
          }
        } else if (
          host.pendingPreAssignHandshake &&
          host.world.selfId === 0 &&
          unitTypeToId(ev.unit.unitType) ===
            unitTypeToId(host.pendingPreAssignHandshake.unit.unitType) &&
          ev.unit.id === host.pendingPreAssignHandshake.unit.id
        ) {
          const pending = host.pendingPreAssignHandshake
          host.pendingPreAssignHandshake = null
          host.world.apply(pending)
        }
      } else if (
        ev.type === 'LoadComplete' ||
        ev.type === 'UnloadComplete' ||
        ev.type === 'GameLogout'
      ) {
        host.pendingPreAssignHandshake = null
        if (ev.type === 'UnloadComplete') {
          host.clientActLoaded = false
        }
      } else if (ev.type === 'SaveChunk') {
        const saveState = host.world.saveChunkState
        const completed = host.world.lastCompletedSave
        if (
          saveState.completedSeq > prevCompletedSaveSeq &&
          saveState.lastCompletedValidD2s &&
          completed !== null
        ) {
          host.onCompletedSaveD2s?.(completed, host.world.questLog.classicEndgameTitleBits)
        }
      }
    }
  } finally {
    host.hudModel.suppressAutoSync = false
  }

  const isGameInitEvent =
    ev.type === 'LoadAct' ||
    ev.type === 'LoadComplete' ||
    (ev.type === 'UnitAssign' && Boolean(ev.isSelf) && (ev.source !== 0x0b || host.world.selfId !== 0))
  if (host.phaseValue === 'entering-game' && isGameInitEvent) {
    host.setPhase('ingame')
  }
  if (isGameInitEvent && !host.appliedPersistedPlayersForGame) {
    applyPersistedPlayersToCurrentGame(host)
  }

  if ((ev as any).type === 'Interact') {
    const raw = ev as any
    const actorType: UnitType = raw.actor?.unitType ?? raw.unit?.unitType ?? raw.unitType ?? 0
    const actorTypeId = unitTypeToId(actorType)
    const actorId = Number(
      raw.actor?.id ?? raw.unit?.id ?? raw.unitId ?? (host.world.selfId || 1),
    )
    const unit = host.world.getUnit(actorType, actorId)
    if (unit && !unit.dead) {
      const isLocalPlayer =
        actorTypeId === 0 && (actorId === host.world.selfId || host.world.selfId === 0)
      if (isLocalPlayer) {
        host.predictor.stop()
        host.predictor.setTargetDirection(unit.targetDirection, false)
      } else if (actorTypeId !== 1) {
        host.interpolator.setEntityTargetDirection(
          actorTypeId,
          actorId,
          unit.targetDirection,
          false,
        )
      }
    }
    host.hudModel.syncFromWorld()
    host.drainWorldSoundRequests()
    return
  }

  switch (ev.type) {
    case 'LoadAct': {
      // D2Client.dll 0x6FB71580 (`LoadingsScreen`): activate in-game Wanderer-door transition overlay
      // and reset progress frame counter (`0..9`) whenever switching acts.
      const actChanged = host.clientActLoaded && host.lastSyncedAreaId !== 0 && host.lastSyncedAreaId !== ev.areaId
      if (actChanged) {
        host.hudManager.beginActLoadingScreen113c?.(ev.act)
      }
      if (host.mapService) {
        try {
          host.mapService.onLoadActPacket(
            {
              act: ev.act,
              mapSeed: ev.mapSeed,
              areaId: ev.areaId,
            },
            { difficulty: host.world.difficulty },
          )
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          host.handleUnexpectedDisconnect(
            `MapService failed to build area ${String(ev.areaId)} (act=${String(ev.act)}, seed=0x${(ev.mapSeed >>> 0).toString(16)}): ${msg}`,
          )
          break
        }
      }
      // D2Client 0x6FB5DB50 → 0x6FAF3F90 ends with `[0x6FBC981C] = max(old, now + 10000)`
      // (0x6FAF4098..0x6FAF40AF): no tick catch-up for 10 s after an act load.
      host.logicClock.suppressCatchUp(performance.now() + LOAD_ACT_NO_CATCH_UP_MS)
      host.interpolator.clear()
      host.hudModel.closeAllPanels()
      host.hudManager.closeAllPanels()
      host.knownAreaIds.clear()
      host.knownAreaIds.add(ev.areaId)
      host.prefetchedGateForAreaId = -1
      const activeView =
        host.mapService?.getActiveLevelView() ??
        (host.levelView && host.levelView.areaId === ev.areaId ? host.levelView : undefined)
      if (activeView) {
        host.prefetchGateNeighbourLevels(activeView)
        host.prefetchedGateForAreaId = activeView.areaId
      }
      host.automapView.setContext(
        ev.mapSeed,
        host.world.difficulty,
        ev.areaId,
        activeView,
      )
      // D2Client.dll 0x6FB12AF0 (`[0x6FBCC204]`): arm post-warp automap reveal delay on act/area load.
      host.minimap?.setPostWarpRevealDelay113c?.(1)
      // D2Client.dll 0x6FB0F3E0: open single-player `.map`/`.ma0..ma3` seed slot session on LoadAct.
      if (host.isSinglePlayerSession?.() && host.minimap) {
        const spCharName = host.world.self.name || 'default'
        host.minimap.openSinglePlayerMapSession113c(spCharName, ev.mapSeed, host.world.difficulty)
      }
      // The new client act gets a fresh environment clock (ENVIRONMENT_Alloc 0x6fd87ba0: noon,
      // ticks 0); S2C 0x53 then syncs it with the server's act.
      host.environmentValue = Environment.alloc()
      host.clientActLoaded = true
      if (preApplyPendingEclipse && (ev.act & 0xff) === 1) {
        // D2Client.dll 0x6faf3fd6..0x6faf401f: apply deferred Tainted Sun eclipse ([0x6fbcc400])
        // on Act II (bl === 1) LoadAct only via D2Common.#10358(gpAct, pRoom, 5, 0, 1).
        host.environmentValue.initialize(ev.areaId, 5, 0, true)
        host.envEffects.refresh(
          host.world.getUnitsByType('object'),
          host.environmentValue.period,
          performance.now(),
        )
      }
      // LoadWeather 0x6fb31750 runs from the render callback while the act load is pending.
      host.weather.onLoadAct(ev.areaId)
      host.lastSyncedAreaId = ev.areaId
      host.audioRuntime.enterLevel(
        ev.areaId,
        periodOfDayToSoundEnvironTod113c(host.environmentValue.cycleIndex),
      )
      host.audioRuntime.playLevelMusic(ev.areaId)
      host.syncAudioSkillPacks()
      if (host.hudManager.actLoadingOverlay113c?.active) {
        host.hudManager.advanceActLoadingProgress113c?.(0.5)
      }
      break
    }

    case 'CanGoToAct': {
      // S2C 0x61 PlayCutscene (D2Client.dll 0x6fb5f940 -> 0x6fb399a0(pkt[1])): plays cinematic `pkt[1]`
      // from the 8-entry table at 0x6fb91314 (see game-completion-113c.ts); never unlocks act travel.
      // An index >= 8 is a FatalAssert (0x6fb399b3).
      const cutsceneId = ev.cutsceneId ?? ev.act
      if (cutsceneId >= CINEMATIC_COUNT_113C) {
        host.handleUnexpectedDisconnect(
          `S2C 0x61 cinematic index ${cutsceneId} >= ${CINEMATIC_COUNT_113C}: D2Client 0x6fb399b3 asserts`,
        )
        break
      }
      // D2Client.dll 0x6FB39A9B..0x6FB39AA5: tear down audio BEFORE cutscene playback
      // (`0x6FB0D110` StopAllChannels, `0x6FB385A0` StopAllRecords, `0x6FAF5520` MusicReset incl. resume markers).
      host.audioRuntime?.onCutsceneStart113c?.()
      // The Bink video (CINEMATIC_BINK_NAMES_113C) is not available in web form, so it is skipped.
      // After the video, D2Client clears `[0x6fbbf2f4]` (`0x6FB39E2C`) and sends C2S 0x48
      // CancelController (`0x6FB39E38`) to clear `pPlayerData->bBusy` (`+0x4c`) in D2Game.dll
      // (`0x6FCEB4E0`). Without this, `PLAYER_IsBusy` (`0x6FC57680`) stays 1.
      const hadExpansionDiabloCompleted = host.world.questLog.expansionDiabloCompleted
      const classicEnd = host.world.questLog.classicEndgameCompleted
      host.world.questLog.expansionDiabloCompleted = false
      host.sendCommand({ type: 'CancelController' })
      if (classicEnd || cutsceneId === CINEMATIC_GAME_COMPLETE_113C) {
        // 0x6FB39E3F..0x6FB39E64: clear `[0x6fbbf2f0]` and leave game. `cutsceneId === 7` (`D2X_OUT`)
        // additionally sets `[0x6fbcc3b0]` (expansion game completion) before `LeaveGame` (`0x6FAF2850`).
        // Classic Act 4 endgame leaves without setting `[0x6fbcc3b0]`; `leaveGame()` builds Classic
        // completion from `[0x6fbcc388]` (`classicEndgameTitleFlag`).
        host.world.questLog.classicEndgameCompleted = false
        if (cutsceneId === CINEMATIC_GAME_COMPLETE_113C) {
          host.completeGame()
        } else {
          void host.leaveGame?.()
        }
        break
      }
      if (hadExpansionDiabloCompleted) {
        syncHostEndgameQuestState113c(host)
      }
      host.hudModel.syncFromWorld()
      break
    }

    case 'EnvironmentSync': {
      // S2C 0x53 (D2Client 0x6fb5e9c0): when the client act is the player's act, D2Common #10358
      // InitializeEnvironment(gpAct, GetRoom(player), cycle, ticks, eclipse), then the EnvEffect
      // refresh 0x6fb56680. The port keeps a single client act, so the act test always holds.
      if (host.world.selfId === 0) {
        // 0x6fb5e9c5 reads `player->pAct` without a null check.
        host.handleUnexpectedDisconnect(
          '0x53 EnvironmentSync before 0x59 AssignPlayer: the 1.13c handler dereferences the player unit',
        )
        break
      }
      if (!host.clientActLoaded) {
        host.handleUnexpectedDisconnect(
          '0x53 EnvironmentSync before 0x03 LoadAct: InitializeEnvironment (#10358) asserts on a null act',
        )
        break
      }
      const envLevelId =
        host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })?.areaId ?? 0
      try {
        host.environmentValue.initialize(envLevelId, ev.cycleIndex, ev.ticks, ev.eclipse)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        host.handleUnexpectedDisconnect(`0x53 EnvironmentSync rejected: ${msg}`)
        break
      }
      host.envEffects.refresh(
        host.world.getUnitsByType('object'),
        host.environmentValue.period,
        performance.now(),
      )
      // D2Client.dll 0x6fb5ea03..0x6fb5ea31: look up local player via 0x6fb54e20 and invoke
      // 0x6fb32fe0 (RecalcEquippedItems) to refresh time-of-day item stats and light radius cache.
      const localPlayerForEnv =
        host.world.selfId !== 0 ? host.world.getUnit('player', host.world.selfId) : undefined
      if (localPlayerForEnv !== undefined) {
        host.world.recalcSelfEquipment()
      }
      if (!host.hudManager?.tradeHallMode) {
        host.audioRuntime.setTimeOfDay(
          periodOfDayToSoundEnvironTod113c(host.environmentValue.cycleIndex),
        )
      }
      break
    }

    case 'OpenUi': {
      if (ev.uiId === 0) {
        host.hudModel.openArtisanWindow('orifice', ev.unitId)
      } else if (ev.uiId === 1) {
        host.hudModel.cancelOrificeUiFromServer()
      } else if (ev.uiId === 4) {
        // D2Client.dll 0x6fb5027b..0x6fb5029d: clear artisan wait state ([0x6fbbb224]=0, state=2).
        host.hudModel.clearArtisanWaitState()
      } else if (ev.uiId === 5) {
        // world.apply(ev) already queued { soundId: extra !== 0 ? 5 : 3 }; pass playSound=false to avoid duplicate playback.
        host.hudModel.completeOrificeUi(ev.extra ?? 0, false)
      } else if (ev.uiId === 6 || ev.uiId === 7) {
        // D2Client.dll 0x6FB50300 -> 0x6FB502D4: S2C 0x58 actions 6 & 7 unconditionally call 0x6FB4F9E0
        // (close UI 0x0E + Inventory UI 0x01) followed by jmp 0x6FAF8150 (cancel NPC / C2S 0x30).
        host.hudModel.completeArtisanUi(ev.uiId, preOpenUiArtisanNpcId || ev.unitId)
      } else if (ev.uiId === 8) {
        host.hudModel.openArtisanWindow('personalize', ev.unitId)
      }
      break
    }

    case 'Chat': {
      // D2Client.dll 0x6fb2f780 -> 0x6fb2fb63: unrecognized S2C 0x26 chatType values (outside {1,2,4,5,6,7}) return immediately.
      if (ev.kind === 'ignored') {
        break
      }
      // D2Client.dll 0x6fb2fb61 -> case 7: open recipe scroll UI 0x25 (0x6fb47a70)
      // Preserves wire color ev.color (pkt[8]), gates on expansion && !npcSpeech, and applies UI 0x25 policy matrix.
      if (ev.kind !== 'event' && ev.eventType === 7) {
        host.hudManager.openRecipeScroll113c(ev.text, ev.color)
      } else if (ev.kind === 'event' && ev.eventType === 0x12 && host.clientActLoaded) {
        // D2Client.dll 0x6fb2e601..0x6fb2e620 ("Diablo Walks the Earth"):
        // D2Common.#10358(gpAct, pRoom, 5, 0, 1) triggers eclipse lighting + env refresh.
        const envLevelId =
          host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })?.areaId ??
          host.world.areaId ??
          0
        host.environmentValue.initialize(envLevelId, 5, 0, true)
        host.envEffects.refresh(
          host.world.getUnitsByType('object'),
          host.environmentValue.period,
          performance.now(),
        )
        if (!host.hudManager?.tradeHallMode) {
          host.audioRuntime.setTimeOfDay(
            periodOfDayToSoundEnvironTod113c(host.environmentValue.cycleIndex),
          )
        }
      }
      break
    }

    case 'RoomReveal': {
      if (ev.areaId > 0) {
        host.knownAreaIds.add(ev.areaId)
      }
      let revealedRoom: LevelRoomView | null = null
      if (host.mapService) {
        try {
          const res = host.mapService.onAddRoomDataPacket({
            roomX: ev.tileX,
            roomY: ev.tileY,
            areaId: ev.areaId,
          })
          revealedRoom = res.room
        } catch {
          // Ignore if act not yet loaded
        }
      }
      const roomForSeed =
        revealedRoom ??
        host.mapService
          ?.peekLevelView?.(ev.areaId, 'all')
          ?.rooms.find((r) => r.tileX === ev.tileX && r.tileY === ev.tileY) ??
        (host.levelView && host.levelView.areaId === ev.areaId
          ? host.levelView.rooms.find((r) => r.tileX === ev.tileX && r.tileY === ev.tileY)
          : undefined) ??
        null
      if (roomForSeed && typeof roomForSeed.room1InitSeed === 'number') {
        host.world.setRevealedRoomSeed(
          ev.areaId,
          ev.tileX,
          ev.tileY,
          roomForSeed.room1InitSeed,
          roomForSeed.worldSubX,
          roomForSeed.worldSubY,
          roomForSeed.subW,
          roomForSeed.subH,
          true,
        )
      }
      host.questFx.onRoomRevealed(ev.areaId, ev.tileX, ev.tileY, () => {
        const room =
          roomForSeed ??
          host.mapService
            ?.peekLevelView?.(DEN_OF_EVIL_LEVEL_ID, 'all')
            ?.rooms.find((r) => r.tileX === ev.tileX && r.tileY === ev.tileY) ??
          null
        if (room) {
          host.world.spawnDenOfEvilLightsInRoom(
            room.worldSubX,
            room.worldSubY,
            room.subW,
            room.subH,
          )
        }
      })
      host.automapView.onServerAddRoom(ev.tileX, ev.tileY, ev.areaId, {
        notifyMapService: false,
      })
      break
    }

    case 'RoomHide': {
      host.questFx.onRoomHidden(ev.areaId, ev.tileX, ev.tileY)
      if (host.mapService) {
        try {
          host.mapService.onRemoveRoomDataPacket({
            roomX: ev.tileX,
            roomY: ev.tileY,
            areaId: ev.areaId,
          })
        } catch {
          // Ignore if act not yet loaded
        }
      }
      host.automapView.onServerRemoveRoom(ev.tileX, ev.tileY, ev.areaId, {
        notifyMapService: false,
      })
      host.pruneMissingInterpolatorEntities()
      if (
        preRoomHideNpcId !== null &&
        host.world.getUnit('monster', preRoomHideNpcId) === undefined
      ) {
        preRemoveNpcCancelId = preRoomHideNpcId
        host.hudModel.cancelNpcSession(preRoomHideNpcId)
        if (host.hudManager.leftPanel === 'vendor') {
          host.hudManager.worldPanels.clearVendorShop()
          host.hudManager.hideLeftPanelFromWorld('vendor')
        }
      }
      if (preRoomHideStashOpen && !host.world.npcInteraction.stashOpen) {
        preRemoveStashClose = true
        host.hudModel.closeStash()
        if (host.hudManager.leftPanel === 'stash') {
          host.hudManager.hideLeftPanelFromWorld('stash')
        }
      }
      break
    }

    case 'UnitAssign': {
      const u = ev.unit
      const uTypeId = unitTypeToId(u.unitType)
      if (ev.source === 0x0b) {
        // D2Client.dll 0x6fb5d6e0: ignore missing unit; on hit sync predictor/camera and clear direction to 0.
        const controlled = host.world.getUnit(u.unitType, u.id)
        if (!controlled) {
          break
        }
        host.interpolator.removeEntity(uTypeId, u.id)
        if (uTypeId === 0) {
          host.syncAudioSkillPacks()
        }
        if (controlled.x !== 0 || controlled.y !== 0) {
          host.predictor.setPosition(controlled.x, controlled.y)
          host.camera.snapTo(controlled.x, controlled.y)
        }
        host.predictor.setDirection(0)
        break
      }
      const isLocalPlayer =
        Boolean(ev.isSelf) ||
        (uTypeId === 0 && host.world.selfId !== 0 && host.world.selfId === u.id)

      if (uTypeId === 0) {
        host.syncAudioSkillPacks()
      }
      if (isLocalPlayer) {
        if (u.x !== 0 || u.y !== 0) {
          host.predictor.setPosition(u.x, u.y)
          host.camera.snapTo(u.x, u.y)
        }
        if (u.direction !== undefined) {
          host.predictor.setDirection(u.direction)
        }
      } else if (uTypeId === 0 && (u.x !== 0 || u.y !== 0)) {
        const assignedUnit = host.world.getUnit(u.unitType, u.id)
        host.interpolator.spawnOrSnap({
          unitType: uTypeId,
          unitId: u.id,
          x: u.x,
          y: u.y,
          ...(u.classId !== undefined
            ? { classId: u.classId }
            : assignedUnit?.classId !== undefined
              ? { classId: assignedUnit.classId }
              : {}),
          ...(u.direction !== undefined ? { dir64: u.direction } : {}),
          ...(assignedUnit?.dead ? { dead: true } : {}),
        })
      }
      if (uTypeId === 2) {
        // S2C 0x51 (D2Client 0x6fb57400) builds a new object unit and runs its init 0x6fad5490,
        // which applies the EnvEffect day/night switch 0x6fad5280 with the client act's period.
        const objectUnit = host.world.getUnit(u.unitType, u.id)
        if (objectUnit === undefined) {
          // D2Client.dll 0x6FB575C0 returns NULL when 0x51 classId/mode is out of bounds; skip 0x6FAD5490 init.
          break
        }
        if (ENV_EFFECT_OBJECTS.has(objectUnit.classId) && !host.clientActLoaded) {
          // 0x6fad5294: the switch reads the period of `gpAct` (#11044 has no null check).
          host.handleUnexpectedDisconnect(
            `0x51 UnitAssign of EnvEffect object class ${String(objectUnit.classId)} before 0x03 LoadAct: its day/night switch reads the period of a null client act`,
          )
          break
        }
        if (
          !host.envEffects.onObjectCreated(
            objectUnit,
            host.environmentValue.period,
            performance.now(),
          )
        ) {
          // 0x6fad564e: without an EnvEffect switch, the init light is `Lit[mode]` of the packet mode.
          const objectRecord =
            Number.isInteger(objectUnit.classId) &&
            objectUnit.classId >= 0 &&
            objectUnit.classId < OBJECTS_TXT_113C.length
              ? OBJECTS_TXT_113C[objectUnit.classId]
              : undefined
          if (
            objectRecord &&
            Number.isInteger(objectUnit.mode) &&
            objectUnit.mode >= 0 &&
            objectUnit.mode < objectRecord.lit.length
          ) {
            setObjectLight(objectUnit, objectRecord, objectLitForMode(objectRecord, objectUnit.mode))
          }
        }
      }
      break
    }

    case 'UnitReassign': {
      // D2Client.dll 0x6FB5F664: unknown unit -> return without touching predictor/camera/interpolator.
      if (!preReassignUnit) break
      const evTypeId = unitTypeToId(ev.unitType)
      const isLocalPlayer =
        evTypeId === 0 && host.world.selfId !== 0 && ev.id === host.world.selfId
      if (isLocalPlayer) {
        // D2Client.dll 0x6FB57E40..0x6FB57E78: clear selectionLocked [0x6FBCC2F8] BEFORE dead guard!
        host.commandMapper.clearSelectionLock()
        if (!preReassignDead) {
          // 1.13c D2Client 0x6FB5F640 → 0x6FB57E20: `0x15` repositions the living player directly,
          // with no tolerance check whatever its flag byte, and drops the path.
          host.predictor.setPosition(ev.at.x, ev.at.y)
          host.camera.snapTo(ev.at.x, ev.at.y)
          if (host.lastSyncedAreaId > 0) {
            host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })
          }
          // 0x6fb58012: the weather 0x6fb31720 after the move (see `resolveReassignWeatherArg`).
          if (reassignWeatherArg !== null) host.weather.onLocalReassign(reassignWeatherArg)
        }
        // 0x6FB5F6EC `cmp esi,[0x6fbcbbfc]` (local player) → `[0x6FBC981C] = max(old, now + 3000)`
        // (0x6FB5F70B..0x6FB5F720).
        host.logicClock.suppressCatchUp(performance.now() + LOCAL_REASSIGN_NO_CATCH_UP_MS)
      } else if (evTypeId === 0 && !preReassignDead) {
        host.interpolator.spawnOrSnap({
          unitType: evTypeId,
          unitId: ev.id,
          x: ev.at.x,
          y: ev.at.y,
        })
      }
      break
    }

    case 'ProtocolSync': {
      // S2C 0x16 UnitPositionUpdate (D2Client.dll 0x6fb5d9d0 -> 0x6fada1b0):
      // sync local player predictor (flag=0 drift check -> C2S 0x5F) and remote unit interpolator.
      if (ev.opcode === 0x16 && ev.entries) {
        for (const entry of ev.entries) {
          if (entry.x === 0 || entry.y === 0) continue
          const evTypeId = unitTypeToId(entry.unitType)
          if (evTypeId === 1) continue // Monsters already ran npcMotion.runDriftCheck0x6FADA1B0
          const unit = host.world.getUnit(entry.unitType, entry.id)
          if (!unit || unit.dead || (evTypeId === 0 && (unit.mode === 0 || unit.mode === 17))) {
            continue
          }
          if (evTypeId === 0 && host.world.selfId !== 0 && entry.id === host.world.selfId) {
            host.verifyLocalPlayerPosition(entry.x, entry.y, { kind: 'unit-update' })
          } else {
            const prev = preSync0x16Pos?.get(`${evTypeId}:${entry.id}`)
            const worldSnapped =
              prev !== undefined &&
              (prev.x !== unit.x || prev.y !== unit.y) &&
              unit.x === entry.x &&
              unit.y === entry.y
            const interp = host.interpolator.getEntityState(evTypeId, entry.id)
            const interpDrifted =
              interp !== null &&
              (Math.abs(entry.x - Math.trunc(interp.x)) > 15 ||
                Math.abs(entry.y - Math.trunc(interp.y)) > 15)
            if (worldSnapped || interpDrifted) {
              if (evTypeId === 0) {
                // D2Client.dll 0x6FADA1B0 -> 0x6FAC8E20: preserve active walk/run path on remote player drift snap.
                host.interpolator.snapPositionPreservingPath(evTypeId, entry.id, entry.x, entry.y)
              } else {
                host.interpolator.spawnOrSnap({
                  unitType: evTypeId,
                  unitId: entry.id,
                  x: entry.x,
                  y: entry.y,
                })
              }
            }
          }
        }
      }
      break
    }

    case 'WalkVerify': {
      // S2C 0x96 WalkVerify (D2Client.dll 0x6fb5d950 -> 0x6fb5c140):
      // writes STAT_STAMINA (in ClientWorld), verifies local player position via 0x6fada1b0
      // with flag=0 and target = ((u16)(x + vx), (u16)(y + vy)), and updates staminaExhausted.
      const selfUnit =
        host.world.selfId !== 0 ? host.world.getUnit('player', host.world.selfId) : undefined
      if (!selfUnit) break
      const isMovementSkillActive =
        Boolean(
          selfUnit.castState &&
            (selfUnit.castState.skillId === 107 ||
              selfUnit.castState.skillId === 132 ||
              selfUnit.castState.skillId === 143 ||
              selfUnit.castState.skillId === 151),
        ) ||
        selfUnit.states.has(18) ||
        host.world.self.states.has(18)
      const isDeadSelf = selfUnit.dead || selfUnit.mode === 0 || selfUnit.mode === 17
      if (!isMovementSkillActive && !isDeadSelf && ev.x !== 0 && ev.y !== 0) {
        const prevSnap = host.predictor.getSnapshot()
        if (prevSnap.logicalX === 0 && prevSnap.logicalY === 0) {
          host.predictor.setPosition(ev.x, ev.y)
          host.camera.snapTo(ev.x, ev.y)
        } else {
          host.verifyLocalPlayerPosition(ev.x, ev.y, {
            kind: 'life-mana',
            vx: ev.vx,
            vy: ev.vy,
          })
        }
      }
      const self = host.world.self
      if (self.maxStamina > 0 || self.stats.has(10) || self.stats.has(11)) {
        host.predictor.setStaminaExhausted(self.stamina <= 0)
      }
      break
    }

    case 'StatSet': {
      if (
        !ev.unit ||
        (unitTypeToId(ev.unit.unitType) === 0 &&
          host.world.selfId !== 0 &&
          ev.unit.id === host.world.selfId)
      ) {
        const self = host.world.self
        if (
          self.maxStamina > 0 ||
          self.stats.has(10) ||
          self.stats.has(11)
        ) {
          host.predictor.setStaminaExhausted(self.stamina <= 0)
        }
      }
      break
    }

    case 'LifeMana': {
      const selfUnit =
        host.world.selfId !== 0 ? host.world.getUnit('player', host.world.selfId) : undefined
      const isDeadSelf =
        preLifeManaDead ||
        Boolean(
          selfUnit &&
            (selfUnit.dead ||
              (selfUnit.flags & 0x10000) !== 0 ||
              selfUnit.mode === 0 ||
              selfUnit.mode === 17),
        )
      // D2Client.dll 0x6fb5ec73 (0x95) / 0x6fb5ed53 (0x18) -> 0x6fada1b0:
      // skip only when x == 0 || y == 0 or UNITFLAG_DEAD (never skip during movement skills;
      // 0x6fada1b0 never teleports local player — it only validates drift and sends C2S 0x5F).
      if (!isDeadSelf && ev.at && ev.at.x !== 0 && ev.at.y !== 0) {
        const prevSnap = host.predictor.getSnapshot()
        if (prevSnap.logicalX === 0 && prevSnap.logicalY === 0) {
          host.predictor.setPosition(ev.at.x, ev.at.y)
          host.camera.snapTo(ev.at.x, ev.at.y)
        } else {
          if (ev.vx === undefined || ev.vy === undefined) {
            throw new Error(
              'LifeMana has a position but no vx/vy motion vector (0x18/0x95/0x96 always carry both)',
            )
          }
          host.verifyLocalPlayerPosition(ev.at.x, ev.at.y, {
            kind: 'life-mana',
            vx: ev.vx,
            vy: ev.vy,
          })
        }
      }
      const self = host.world.self
      if (
        self.maxStamina > 0 ||
        self.stats.has(10) ||
        self.stats.has(11)
      ) {
        host.predictor.setStaminaExhausted(self.stamina <= 0)
      }
      break
    }

    case 'UnitMove': {
      const evAny = ev as any
      const evTypeId =
        typeof evAny.unitType === 'number' ? evAny.unitType : unitTypeToId(ev.unitType)
      if (evTypeId === 1) {
        // Monsters are driven by `this.world.npcMotion` (1.13c D2Client + D2Common DynamicPath).
        break
      }
      const evUnitId = Number(evAny.id ?? evAny.unitId ?? (evTypeId === 0 ? 1 : 0))
      const unit = host.world.getUnit(evTypeId as UnitType, evUnitId)
      const isWirePlayerMove = ev.source === 0x0f || ev.source === 0x10
      if (isWirePlayerMove && (!unit || evTypeId !== 0)) {
        break
      }
      if (
        isWirePlayerMove &&
        (host.world.deferUnitPackets113c || evAny.deferToUnitQueue113c === true)
      ) {
        // Deferred onto the per-unit FIFO queue (unit+0xd8) in ClientWorld; wait until tick drain.
        break
      }
      if (
        isWirePlayerMove &&
        evTypeId === 0 &&
        ev.moveType !== undefined &&
        ev.moveType !== 0x00 &&
        ev.moveType !== 0x01 &&
        ev.moveType !== 0x17 &&
        ev.moveType !== 0x18
      ) {
        // Non-locomotion 0x0F / 0x10 command (e.g. 0x13 non-FHR hit): run flag=0 drift check on `from`
        // for local player without overwriting player mode or stopping movement on 0x13.
        if (
          host.world.selfId !== 0 &&
          evUnitId === host.world.selfId &&
          ev.from &&
          ev.from.x !== 0 &&
          ev.from.y !== 0 &&
          !unit?.dead &&
          unit !== undefined &&
          (unit.flags & 0x10000) === 0 &&
          unit.mode !== 0 &&
          unit.mode !== 17
        ) {
          host.verifyLocalPlayerPosition(ev.from.x, ev.from.y, { kind: 'unit-update' })
        }
        if (ev.moveType === 0x08 || ev.moveType === 0x09) {
          if (host.world.selfId !== 0 && evUnitId === host.world.selfId) {
            host.predictor.stop()
          } else {
            host.interpolator.freezeEntityAt({ unitType: evTypeId, unitId: evUnitId })
          }
        }
        break
      }
      if (
        unit?.dead ||
        (isWirePlayerMove &&
          unit !== undefined &&
          ((unit.flags & 0x10000) !== 0 || unit.mode === 0 || unit.mode === 17))
      ) {
        break
      }
      const is0x10TargetCmd =
        ev.source === 0x10 &&
        evTypeId === 0 &&
        (ev.moveType === 0x00 || ev.moveType === 0x18)
      const is0x10TargetMissing =
        is0x10TargetCmd &&
        (ev.target === undefined ||
          (host.world.getUnit(ev.target.unitType, ev.target.id) === undefined &&
            !(
              unitTypeFromId(ev.target.unitType) === 'player' &&
              host.world.selfId !== 0 &&
              ev.target.id === host.world.selfId
            )))
      if (is0x10TargetMissing && unit && unit.moveMode === 'stop' && !unit.moving) {
        // D2Client.dll 0x6fac9963 / 0x6fac99a2 -> 0x6fada070 failed target lookup -> 0x6fac98fa (NU/TN):
        // preserve the L3 neutral fallback instead of overwriting mode back to WL/TW/RN or starting movement.
        const isLocal = host.world.selfId !== 0 && evUnitId === host.world.selfId
        const prevMode = unit.mode
        const inTown = host.isSubTileInTown(unit.x, unit.y)
        unit.mode = inTown ? 5 : 1
        if (isLocal) {
          if (
            ev.from &&
            ev.from.x !== 0 &&
            ev.from.y !== 0 &&
            (unit.flags & 0x10000) === 0 &&
            prevMode !== 0 &&
            prevMode !== 17
          ) {
            host.verifyLocalPlayerPosition(ev.from.x, ev.from.y, { kind: 'unit-update' })
          }
        } else {
          host.interpolator.freezeEntityAt({ unitType: evTypeId, unitId: evUnitId, x: unit.x, y: unit.y })
        }
        break
      }
      const is0x10LocCmd =
        ev.source === 0x10 && (ev.moveType === 0x01 || ev.moveType === 0x17)
      const rawToX = Number(evAny.to?.x ?? evAny.targetX ?? evAny.x ?? 0)
      const rawToY = Number(evAny.to?.y ?? evAny.targetY ?? evAny.y ?? 0)
      let toX =
        unit?.targetX !== undefined && (rawToX === 0 || evAny.target !== undefined || is0x10LocCmd)
          ? unit.targetX
          : rawToX
      let toY =
        unit?.targetY !== undefined && (rawToY === 0 || evAny.target !== undefined || is0x10LocCmd)
          ? unit.targetY
          : rawToY
      const explicitFromX = evAny.from?.x ?? evAny.currentX ?? evAny.x
      const explicitFromY = evAny.from?.y ?? evAny.currentY ?? evAny.y
      const existingInterp = host.interpolator.getEntityState(evTypeId, evUnitId)
      const fromX =
        explicitFromX !== undefined
          ? Number(explicitFromX)
          : !existingInterp && preMoveUnitPos !== undefined
            ? preMoveUnitPos.x
            : undefined
      const fromY =
        explicitFromY !== undefined
          ? Number(explicitFromY)
          : !existingInterp && preMoveUnitPos !== undefined
            ? preMoveUnitPos.y
            : undefined

      if (
        !is0x10LocCmd &&
        ev.target &&
        ((rawToX === 0 && rawToY === 0) ||
          (ev.from !== undefined && rawToX === ev.from.x && rawToY === ev.from.y))
      ) {
        const targetPos = host.resolveTargetUnitWorldPos(ev.target.unitType, ev.target.id)
        if (targetPos) {
          toX = targetPos.x
          toY = targetPos.y
        }
        if (unit && (toX !== 0 || toY !== 0)) {
          unit.targetX = toX
          unit.targetY = toY
        }
      }
      const isLocalPlayer =
        evTypeId === 0 && (evUnitId === host.world.selfId || host.world.selfId === 0)
      const preOverwriteMode = unit?.mode
      if (unit && unit.unitType === 'player') {
        const posForTownX = ev.mode === 'stop' ? toX : Number(fromX ?? unit.x ?? toX)
        const posForTownY = ev.mode === 'stop' ? toY : Number(fromY ?? unit.y ?? toY)
        const inTown = host.isSubTileInTown(posForTownX, posForTownY)
        const isStaminaDepleted =
          isLocalPlayer &&
          (host.predictor.isStaminaExhausted() ||
            ((host.world.self.maxStamina > 0 ||
              host.world.self.stats.has(10) ||
              host.world.self.stats.has(11)) &&
              host.world.self.stamina <= 0))
        if (ev.mode === 'stop') {
          unit.mode = inTown ? 5 : 1
        } else if (ev.mode === 'run' && !isStaminaDepleted) {
          unit.mode = 3
        } else if (ev.mode === 'knockback') {
          unit.mode = 19
        } else {
          unit.mode = inTown ? 6 : 2
          if (isStaminaDepleted && unit.moveMode === 'run') {
            unit.moveMode = 'walk'
          }
        }
      }
      if (isLocalPlayer) {
        if (
          isWirePlayerMove &&
          ev.from &&
          ev.from.x !== 0 &&
          ev.from.y !== 0 &&
          ((unit?.flags ?? 0) & 0x10000) === 0 &&
          preOverwriteMode !== 0 &&
          preOverwriteMode !== 17
        ) {
          host.verifyLocalPlayerPosition(ev.from.x, ev.from.y, { kind: 'unit-update' })
        }
        if (ev.mode === 'stop') {
          host.verifyLocalPlayerPosition(toX, toY, { kind: 'player-stop' })
        }
      } else if (ev.mode === 'stop') {
        const motionState = host.interpolator.stopEntity({
          unitType: evTypeId,
          unitId: evUnitId,
          x: toX,
          y: toY,
        })
        if (unit) {
          unit.x = motionState.x
          unit.y = motionState.y
          unit.targetX = motionState.targetX
          unit.targetY = motionState.targetY
          unit.moving = motionState.moving
          if (motionState.moving && evTypeId === 0) {
            const unitInTown = host.isSubTileInTown(motionState.x, motionState.y)
            unit.mode = motionState.running ? 3 : unitInTown ? 6 : 2
            unit.moveMode = motionState.running ? 'run' : 'walk'
          } else {
            unit.moveMode = 'stop'
          }
          unit.targetUnit = undefined
          unit.syncTurnState(motionState.dir64, motionState.targetDir64, motionState.stepDir)
        }
      } else {
        const resolvedVelPct =
          ev.velocityPercent ??
          (evTypeId === 0 && unit
            ? host.world.resolvePlayerAnimSpeed(unit.mode, evUnitId).velocityPercent
            : undefined)
        const motionState = host.interpolator.startMove({
          unitType: evTypeId,
          unitId: evUnitId,
          classId: unit?.classId,
          ...(fromX !== undefined ? { currentX: fromX } : {}),
          ...(fromY !== undefined ? { currentY: fromY } : {}),
          targetX: toX,
          targetY: toY,
          running: ev.mode === 'run',
          ...(resolvedVelPct !== undefined ? { velocityPercent: resolvedVelPct } : {}),
          ...(ev.pathType !== undefined ? { pathType: ev.pathType } : {}),
        })
        if (unit) {
          unit.x = motionState.x
          unit.y = motionState.y
          unit.targetX = motionState.targetX
          unit.targetY = motionState.targetY
          unit.moving = motionState.moving
          unit.syncTurnState(motionState.dir64, motionState.targetDir64, motionState.stepDir)
        }
        const worldUnit = host.world.getUnit(ev.unitType, evUnitId)
        if (worldUnit && ev.target) {
          host.interpolator.setEntityTargetDirection(
            evTypeId,
            evUnitId,
            worldUnit.targetDirection,
            false,
          )
        }
      }
      break
    }

    case 'UnitSkillEvent': {
      // S2C 0xA3 handler 0x6fb5efb0: the packet is dropped when the caster is unknown (0x6fb5efd7);
      // the target lookup is not checked. Thunder Storm's client function (#84, 0x6fb24350) forces
      // the lightning here (see `unitSkillEventForcesLightning113c`), while `ClientWorld.apply`
      // spawns fn #84's `thunderstorm1` client missile and attaches its `lightning` overlay.
      const casterKnown = host.unitKnownByRawType(ev.caster.rawUnitType, ev.caster.id)
      const targetKnown = host.unitKnownByRawType(ev.target.rawUnitType, ev.target.id)
      if (unitSkillEventForcesLightning113c({ skill: ev.skill, casterKnown, targetKnown })) {
        host.weather.forceLightning()
      }
      break
    }

    case 'SkillCast': {
      const raw = ev as any
      // Triggered skills (S2C 0x99 / 0x9A, D2Client.dll 0x6fb79030) issue no unit command: movement and
      // facing of the caster continue untouched.
      if (raw.triggered === true) break
      if (host.world.deferUnitPackets113c || raw.deferToUnitQueue113c === true) {
        // S2C 0x4C / 0x4D (unit+0xd8 FIFO queue, D2Client 0x6fb5c630): defer predictor.stop() and
        // setTargetDirection() until the unit's queued packet drains in world.tick() (via
        // ClientWorld.onQueuedUnitPacketDrained -> applySkillCastSessionSideEffects).
        break
      }
      applySkillCastSessionSideEffects(host, ev)
      break
    }

    case 'UnitMode': {
      if (ev.eventCode !== undefined || ev.source === 0x0e) {
        // S2C 0x0E is queued on unit+0xd8 until the unit's 25 Hz tick (0x6fb5c630 / 0x6fb5bc20).
        break
      }
      const uType = unitTypeToId(ev.unitType)
      if (uType !== 0) {
        // Monsters are driven by `this.world.npcMotion`; objects/items/tiles are static.
        break
      }
      const uId = ev.id
      const unit = host.world.getUnit(ev.unitType, uId)
      if ((ev.source === 0x0c || ev.source === 0x0d) && !unit) {
        break
      }
      const isNoFhrHit = ev.rawCmd === 0x13 && ev.mode === undefined
      const isLocalPlayer =
        uType === 0 &&
        (ev.source === 0x0c || ev.source === 0x0d
          ? host.world.selfId !== 0 && uId === host.world.selfId
          : uId === host.world.selfId || host.world.selfId === 0)
      if (isLocalPlayer) {
        if (ev.mode === 0 || ev.mode === 17) {
          host.predictor.stop()
        }
        if (ev.source === 0x0d && ev.at && ev.at.x !== 0 && ev.at.y !== 0) {
          if (ev.rawCmd === 0x06 || ev.rawCmd === 0x12 || ev.rawCmd === 0x13) {
            host.verifyLocalPlayerPosition(ev.at.x, ev.at.y, { kind: 'player-stop' })
          } else if (ev.rawCmd === 0x08 || ev.rawCmd === 0x19) {
            host.verifyLocalPlayerPosition(ev.at.x, ev.at.y, { kind: 'unit-update' })
          } else if (ev.rawCmd === 0x07 && !unit?.dead && !preUnitModeDead) {
            // D2Client.dll 0x6FADA460: local player StopUnitAtCoords > 1 sub-tile -> WALK (0x01) catch-up.
            const pred = host.predictor.getSnapshot()
            if (
              Math.abs(Math.trunc(ev.at.x) - Math.trunc(pred.logicalX)) > 1 ||
              Math.abs(Math.trunc(ev.at.y) - Math.trunc(pred.logicalY)) > 1
            ) {
              host.predictor.setPath([{ x: ev.at.x, y: ev.at.y }], false)
            }
          }
        }
      } else if (isNoFhrHit) {
        // D2Client.dll 0x6fac9a0d..0x6fac9ac2: non-FHR hit does NOT stop remote player movement;
        // only snap interpolator if drift exceeded flag-1 threshold (10), preserving active waypoints (0x6FAC8E20).
        if (ev.at && ev.at.x !== 0 && ev.at.y !== 0) {
          const interp = host.interpolator.getEntityState(uType, uId)
          if (
            interp !== null &&
            (Math.abs(ev.at.x - Math.trunc(interp.x)) > 10 ||
              Math.abs(ev.at.y - Math.trunc(interp.y)) > 10)
          ) {
            host.interpolator.snapPositionPreservingPath(uType, uId, ev.at.x, ev.at.y)
          }
        }
      } else {
        const isDeadMode =
          Boolean(unit?.dead) ||
          (uType === 0 && (ev.mode === 0 || ev.mode === 17)) ||
          (uType !== 0 && ev.lifePct !== undefined && ev.lifePct <= 0)
        if (isDeadMode) {
          // D2Client.dll 0x6fac9c1b (0x0D cmd 0x09 DD) never touches position; cmd 0x08 (DT, 0x6fac9b8d)
          // already ran the flag-0 drift check (0x6fada1b0) into unit.x/y at L3.
          const useUnitPosFrom0x0D = ev.source === 0x0d && (ev.rawCmd === 0x09 || ev.rawCmd === 0x08)
          const usePacketAt =
            !useUnitPosFrom0x0D && ev.at !== undefined && (ev.at.x !== 0 || ev.at.y !== 0)
          const hasMotionState = host.interpolator.getEntityState(uType, uId) !== null
          const deathX = useUnitPosFrom0x0D
            ? unit?.x
            : usePacketAt
              ? ev.at!.x
              : hasMotionState
                ? undefined
                : unit?.x
          const deathY = useUnitPosFrom0x0D
            ? unit?.y
            : usePacketAt
              ? ev.at!.y
              : hasMotionState
                ? undefined
                : unit?.y
          const frozen = host.interpolator.freezeEntityAt({
            unitType: uType,
            unitId: uId,
            ...(deathX !== undefined ? { x: deathX } : {}),
            ...(deathY !== undefined ? { y: deathY } : {}),
          })
          if (unit) {
            unit.x = frozen.x
            unit.y = frozen.y
            unit.targetX = frozen.x
            unit.targetY = frozen.y
            unit.setDirection(frozen.dir64)
          }
        } else {
          host.interpolator.unfreezeEntity(uType, uId)
          // For 0x0D cmd 0x07 (NU/TN, 0x6fada460), let stopEntity smoothly finish the final sub-tile
          // to ev.at; for drift-checked cmds (0x06/0x12 flag=1, 0x19 flag=0), sync to L3's gated unit.x/y.
          const isDriftGated0x0D = ev.source === 0x0d && ev.rawCmd !== 0x07
          const stopX = isDriftGated0x0D
            ? unit?.x
            : ev.at && (ev.at.x !== 0 || ev.at.y !== 0)
              ? ev.at.x
              : unit?.x
          const stopY = isDriftGated0x0D
            ? unit?.y
            : ev.at && (ev.at.x !== 0 || ev.at.y !== 0)
              ? ev.at.y
              : unit?.y
          const isMovingMode =
            ev.mode === 2 || ev.mode === 3 || ev.mode === 6 || ev.mode === 19
          const skipNonMode0x0D = ev.source === 0x0d && ev.mode === undefined
          if (stopX !== undefined && stopY !== undefined && !isMovingMode && !skipNonMode0x0D) {
            const isNeutralStop = ev.mode === 1 || ev.mode === 5
            const isReviveSnap = isNeutralStop && preUnitModeDead
            const stopped = host.interpolator.stopEntity({
              unitType: uType,
              unitId: uId,
              x: stopX,
              y: stopY,
              ...(isNeutralStop && !isReviveSnap ? {} : { hardSnapThreshold: 0 }),
            })
            if (unit) {
              unit.x = stopped.x
              unit.y = stopped.y
              unit.targetX = stopped.targetX
              unit.targetY = stopped.targetY
              unit.moving = stopped.moving
              if (stopped.moving && uType === 0 && isNeutralStop) {
                // D2Client.dll 0x6FADA460: living remote player > 1 sub-tile dispatches RUN (0x17).
                unit.mode = 3
                unit.moveMode = 'run'
              } else {
                unit.moveMode = 'stop'
              }
              unit.targetUnit = undefined
              unit.syncTurnState(stopped.dir64, stopped.targetDir64, stopped.stepDir)
            }
          }
        }
      }
      break
    }

    case 'UnitRemove': {
      // D2Client.dll 0x6FB5CA40: if own roster merc was protected from removal, keep interpolator state intact.
      const unitStillPresent = host.world.getUnit(ev.unitType, ev.id) !== undefined
      if (!unitStillPresent) {
        host.interpolator.removeEntity(unitTypeToId(ev.unitType), ev.id)
      } else {
        preRemoveNpcCancelId = null
      }
      if (preRemoveNpcCancelId !== null) {
        host.hudModel.cancelNpcSession(preRemoveNpcCancelId)
        if (host.hudManager.leftPanel === 'vendor') {
          host.hudManager.worldPanels.clearVendorShop()
          host.hudManager.hideLeftPanelFromWorld('vendor')
        }
      }
      if (preRemoveStashClose) {
        host.hudModel.closeStash()
        if (host.hudManager.leftPanel === 'stash') {
          host.hudManager.hideLeftPanelFromWorld('stash')
        }
      }
      break
    }

    case 'Trade': {
      // D2Client.dll 0x6fb09f9a..0x6fb09fb4 / 0x6fb0a1ba..0x6fb0a1d4: apply UI 0x17 conflict closes/NPC cancel.
      const tradeUiFx = host.world.consumePendingTradeUiEffects()
      if (tradeUiFx) {
        if (tradeUiFx.uiCloseIds.length > 0) {
          host.hudManager.applyUiPolicyClosesForExternal113c(tradeUiFx.uiCloseIds)
        }
        if (tradeUiFx.uiCancelNpc) {
          const cancelNpcId = host.world.npcInteraction.npcId ?? preApplyNpcId
          if (cancelNpcId !== null) {
            host.hudModel.cancelNpcSession(cancelNpcId)
          }
        }
      }
      // D2Client.dll 0x6fb09ed0 protocol replies (wire-only; world.apply already set exact v1.13c state,
      // so 0x6fb09650 error-cancel preserves panelOpen, gold, trade items, _inventoryMode, and tradeState=7):
      // - 0x01 busy / invalid-state error-cancel / 0x02 non-zero state -> C2S 0x4F subcmd=2 (TradeCancel)
      // - 0x06 while trade UI open (0x6fb0a3e4) -> C2S 0x4F subcmd=8 (TradeGold, selfGold)
      const replies = host.world.drainPendingTradeReplies()
      for (const reply of replies) {
        sendWireCommandWithoutWorldNote(host, {
          type: 'ClickButton',
          buttonId: reply.buttonId,
          button: reply.buttonId,
          amount: reply.amount,
          complement: reply.amount,
        })
      }
      break
    }

    case 'QuestState': {
      if (ev.kind === 'item' || ev.source === 0x50) {
        const arr = ev.quests ?? ev.flags ?? []
        const itemQuestKind = (arr[0] ?? 0) & 0xffff
        const fx50 = host.world.consumePendingQuest50Effects()
        if (
          itemQuestKind === 1 &&
          typeof host.automapView.setStaffTombLevelOverride === 'function' &&
          (((host.world.quests[12] ?? 0) & 0x2001) !== 0 || (host.world.questTombOffset & 0xffff) > 0)
        ) {
          host.automapView.setStaffTombLevelOverride(66 + (host.world.questTombOffset & 0xffff))
        }
        // D2Client.dll 0x6fb2acc0 (type 4): only copies 12B to 0x6fbc3950 and zeroes [0x6fbc3b14];
        // does NOT auto-open barkscroll (opened when reading the scroll item).
        // D2Client.dll 0x6faf5e65..0x6faf5ea1 (type 2): SetUIState(0x23, 0, 0) OPENS expansion merc
        // portrait icon UI 0x23 (`world.questLog.mercIconOpen`, skipped on Classic / dead) and triggers
        // first-time hireling tutorial popup when `PopupHireling == 0` (`popupHirelingTip`).
        if (fx50?.openMercIconUi) {
          host.hudManager.setMercPortraitIconOpen113c?.(true)
        }
        if (fx50?.popupHirelingTip) {
          host.hudManager.showHirelingTutorialPopup113c?.()
        }
        // D2Client.dll 0x6face070: consume S2C 0x50 type 36 pending Baal throne class 0x95 client monsters.
        if (host.world.questLog.baalThroneMonsterPending) {
          host.world.spawnPendingBaalThroneClientMonsters113c()
        }
        if (fx50?.sendLeaveGame0x69) {
          // D2Client.dll 0x6fb12eae -> 0x6fac4660: send raw 1-byte C2S 0x69 LeaveGame via D2Net.#10024
          // without synchronously firing NpcCancel or wiping world/questLog flags; flags
          // [0x6fba8c9c]=0, [0x6fbcc404]=1, [0x6fbcc3a4]=1 are already recorded on world.questLog.
          sendWireCommandWithoutWorldNote(host, { type: 'LeaveGame' })
        }
      } else if (ev.kind === 'status' || ev.source === 0x5d) {
        const fx5d = host.world.consumePendingQuest5DEffects()
        if (fx5d?.triggerEclipse && host.clientActLoaded) {
          // D2Client.dll 0x6face1fa -> 0x6faf3830 -> D2Common.#10358(gpAct, pRoom, 5, 0, 1) (Tainted Sun eclipse).
          const envLevelId =
            host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })?.areaId ??
            host.world.areaId ??
            0
          host.environmentValue.initialize(envLevelId, 5, 0, true)
          host.envEffects.refresh(
            host.world.getUnitsByType('object'),
            host.environmentValue.period,
            performance.now(),
          )
          if (!host.hudManager?.tradeHallMode) {
            host.audioRuntime.setTimeOfDay(
              periodOfDayToSoundEnvironTod113c(host.environmentValue.cycleIndex),
            )
          }
        }
        if (fx5d && fx5d.uiCloseIds.length > 0) {
          host.hudManager.applyUiPolicyClosesForExternal113c(fx5d.uiCloseIds)
        }
        if (fx5d?.uiCancelNpc) {
          const cancelNpcId = host.world.npcInteraction.npcId ?? preApplyNpcId
          if (cancelNpcId !== null) {
            host.hudModel.cancelNpcSession(cancelNpcId)
          }
        }
        // D2Client.dll 0x6face160 consumers:
        // (1) Duriel 0xD3 (or other) monster preload requests (`0x6fb1a0c0` -> `ClientWorld._monsterPreloadRequests`, drained by `main.ts`)
        const preloadClasses = host.world.questLog.drainPendingPreloadMonsterClasses113c()
        for (const clsId of preloadClasses) {
          host.world.requestMonsterPreload?.(clsId)
        }
        // (2) A4Q3 Diablo endgame countdown timer (`0x6fb021a0`) & Classic/LoD Diablo/Baal victory flags (`0x6faf2bd0`)
        if (host.world.questLog.classicEndgameTitleFlag) {
          host.onClassicEndgameTriggered?.()
        }
        if (
          host.world.questLog.endgameCountdownDeadlineSec > 0 ||
          host.world.questLog.classicEndgameCompleted ||
          host.world.questLog.expansionDiabloCompleted ||
          host.world.questLog.baalQuestCompletedFlag ||
          host.world.questLog.diabloDeathUnitId !== -1
        ) {
          syncHostEndgameQuestState113c(host)
        }
      }
      if (ev.kind === 'availability' || ev.source === 0x5e) {
        // S2C 0x5E handler 0x6fb5c090: the Den of Evil light reads byte 1 (A1Q1).
        if (ev.availabilityBytes === undefined) {
          throw new Error('S2C 0x5E GameQuestAvailability event without its 37 availability bytes')
        }
        host.questFx.onQuestAvailability(ev.availabilityBytes)
      } else if (ev.kind === 'special' || ev.source === 0x89) {
        const eventId = ev.specialEventId ?? ev.quests[0]
        if (eventId === undefined) {
          throw new Error('S2C 0x89 SpecialQuestEvent event without an event id')
        }
        host.questFx.onSpecialQuestEvent(eventId, {
          findStoneAlpha: () => host.findStoneAlphaNearLocalPlayer(),
          spawnCairnStones: (x, y) => {
            host.world.spawnCairnStonesController(x, y)
          },
          spawnDiabloAppearsIfInChaosSanctuary: () => {
            host.spawnDiabloAppearsIfInChaosSanctuary()
          },
          spawnHoradricStaffIfOrificeNear: () => {
            host.spawnHoradricStaffIfOrificeNear()
          },
          spawnHellforgeShowIfForgeNear: () => {
            host.spawnHellforgeShowIfForgeNear()
          },
          spawnTaintedSunShowIfAltarNear: () => {
            host.spawnTaintedSunShowIfAltarNear()
          },
          spawnAnyaRescueShowIfAnyaNear: () => {
            host.spawnAnyaRescueShowIfAnyaNear()
          },
          startNihlathakShowIfNear: () => {
            host.startNihlathakShowIfNear()
          },
          armWorldstoneShake: () => {
            host.world.armWorldstoneShake()
          },
          armEndgameCountdown: (durationSec) => {
            // D2Client.dll 0x6FB02420: unconditionally set [0x6FBCC2E8] = Fog.#10055() + 0x5A (90 s).
            const rawClockMs = (host.world as { readonly _worldClockMs?: number })._worldClockMs
            const nowMs = typeof rawClockMs === 'number' && rawClockMs > 0 ? rawClockMs : Date.now()
            host.world.questLog.setEndgameCountdownUnconditional113c(
              durationSec,
              Math.max(1, Math.floor(nowMs / 1000)),
            )
            syncHostEndgameQuestState113c(host)
          },
        })
      } else if (ev.source === 0x28 && ev.updateType !== undefined && ev.updateType !== 6) {
        // D2Client.dll 0x6fafb8a0: raw unit table lookup `(updateType, unitId)` with NO 0->1 fallback:
        // - If found (0..5) and within D2Game's 10-subtile tether (0x6fceb690, #1979): send C2S 0x2F(updateType, unitId).
        // - If NOT found (including unitId===0 and updateType>6!) (0x6fafb8ee..0x6fafb94b):
        //   clear all pending interactions/queued actions (pPlayerData+0x150..+0x15C) and send
        //   C2S 0x30(u32(pkt[6] = ev.timer), unitId).
        const rawType = ev.updateType
        const unitId = (ev.unitId ?? 0) >>> 0
        const foundUnit =
          rawType >= 0 && rawType <= 5
            ? host.world.getUnit(rawType as UnitTypeId, unitId)
            : undefined
        if (foundUnit) {
          const predSnap = host.predictor.getSnapshot()
          const selfX = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.x : host.world.self.x
          const selfY = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.y : host.world.self.y
          const inRange =
            rawType !== 1 || isWithinNpcInteractTether113c(selfX, selfY, foundUnit.x, foundUnit.y)
          if (inRange) {
            if (rawType === 1) {
              host.commandMapper.clearPendingNpcInteract(unitId)
            }
            host.forwardCommandToAdapter({
              type: 'NpcInit',
              target: { unitType: rawType as UnitTypeId, id: unitId },
            })
            // D2Client.dll 0x6FAFBA7A..0x6FAFBAA9 -> 0x6FAFBBEC (0x6FAF7B20):
            // If player is holding an item on cursor (`D2Common.#11017(Inv_GetCursorItem) != NULL`),
            // immediately cancel interaction via C2S 0x30 without opening speech or menu.
            if (
              rawType === 1 &&
              (host.world.containers.cursor !== null || host.hudManager.inventory.cursorItem !== null)
            ) {
              host.forwardCommandToAdapter({
                type: 'NpcCancel',
                target: { unitType: 1 as UnitTypeId, id: unitId },
                npcId: unitId,
              })
            }
          } else {
            host.commandMapper.clearAllPendingInteractions()
            const cancelType = ev.timer !== undefined ? ev.timer & 0xff : rawType
            host.forwardCommandToAdapter({
              type: 'NpcCancel',
              target: { unitType: cancelType as UnitTypeId, id: unitId },
              npcId: unitId,
            })
          }
        } else {
          host.commandMapper.clearAllPendingInteractions()
          const actionType = (ev.timer ?? 0) & 0xff
          // Wire-only C2S 0x30(u32(pkt[6]), unitId) so an unrelated active NPC session / _itemAcceptState
          // is not torn down; world.apply(ev) already executed 0x6faf6a60(unitId) cleanup.
          sendWireCommandWithoutWorldNote(host, {
            type: 'NpcCancel',
            target: { unitType: actionType as UnitTypeId, id: unitId },
            npcId: unitId,
          })
        }
      }
      break
    }

    case 'StateSet': {
      if (stateSetUnitKnown) {
        host.runStateSetFunctions(ev)
      }
      break
    }

    case 'Pong': {
      if (ev.rttMs !== undefined) {
        host.pingMsValue = ev.rttMs
      }
      break
    }

    case 'LoadComplete': {
      // S2C 0x04 LoadDone (D2Client.dll 0x6fb5dfe0): zero pPlayerData+0x150..+0x15C pending interaction/queued skill fields
      // and finish any active in-game Wanderer-door transition overlay (`0x6FB71580`).
      host.commandMapper.clearAllPendingInteractions()
      host.commandMapper.assists?.cancelPending?.()
      host.hudManager.finishActLoadingScreen113c?.()
      break
    }

    case 'UnloadComplete': {
      // S2C 0x05 UnloadDone (D2Client.dll 0x6fb5cb70 -> 0x6fb30220 WeatherFree): unload current act weather and clear pending interactions.
      host.weather.onUnloadDone()
      host.commandMapper.clearAllPendingInteractions()
      host.commandMapper.assists?.cancelPending?.()
      break
    }

    case 'GameLogout': {
      if (host.phaseValue === 'ingame' || host.phaseValue === 'entering-game') {
        if (ev.reason !== undefined) {
          // S2C 0xB4 TimeoutReason (D2Client.dll 0x6fb5cbf0 -> 0x6faf3550 -> 0x6fba4790): preserve & localize reason.
          const info = resolveD2gs0xB4ErrorInfo113c(ev.reason, {
            expansion: host.world.expansion,
          })
          const reasonHex = `0x${(ev.reason >>> 0).toString(16).padStart(2, '0')}`
          const localized = getTblLang() === 'ENG' ? info.messageEn : info.messageZh
          host.handleUnexpectedDisconnect(
            `${localized} (reason=${reasonHex}, errorCode=${info.errorCode})`,
            'error',
            false,
            info.errorCode,
          )
        } else {
          host.handleUnexpectedDisconnect('Game session ended (GameLogout)', 'closed', false, 7)
        }
      }
      break
    }

    default:
      break
  }

  // Emit any newly added chat entries (tagged with D2GS game-server origin so Battle.net lobby UI never ingests them).
  // Compare monotonic entry IDs rather than `chatLog.length` so emission keeps working once the 128-entry cap is full.
  const latestChatEntry = host.world.chatLog.at(-1)
  if (latestChatEntry && (latestChatEntry.id ?? 0) > prevLastChatId) {
    let firstNewIdx = host.world.chatLog.length - 1
    while (firstNewIdx > 0 && (host.world.chatLog[firstNewIdx - 1]?.id ?? 0) > prevLastChatId) {
      firstNewIdx -= 1
    }
    for (let i = firstNewIdx; i < host.world.chatLog.length; i++) {
      const chatEntry = host.world.chatLog[i]
      if (chatEntry) {
        const emittedEntry: ChatLogEntry = chatEntry.source
          ? chatEntry
          : { ...chatEntry, source: 'd2gs' }
        for (const listener of host.chatListeners) {
          listener(emittedEntry)
        }
      }
    }
  }

  if (ev.type === 'RoomReveal' || ev.type === 'RoomHide') {
    const prevArea = host.lastSyncedAreaId > 0 ? host.lastSyncedAreaId : host.world.areaId
    host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })
    if (
      host.world.areaId !== prevArea ||
      preRemoveNpcCancelId !== null ||
      preRemoveStashClose
    ) {
      host.hudModel.syncFromWorld()
    } else {
      host.hudModel.syncTargetMonsterFromWorld()
    }
  } else if (
    host.hudModel.isFastPathMonsterEvent(ev) &&
    preRemoveNpcCancelId === null &&
    !preRemoveStashClose
  ) {
    host.hudModel.syncTargetMonsterFromWorld()
  } else if (
    host.hudModel.isFastPathVitalsEvent(ev) &&
    preRemoveNpcCancelId === null &&
    !preRemoveStashClose
  ) {
    const prevArea = host.lastSyncedAreaId > 0 ? host.lastSyncedAreaId : host.world.areaId
    host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })
    if (
      host.world.areaId !== prevArea ||
      preRemoveNpcCancelId !== null ||
      preRemoveStashClose
    ) {
      host.hudModel.syncFromWorld()
    } else {
      host.hudModel.syncVitalsFromWorld()
    }
  } else {
    // Synchronize active area and AutomapView from current player position (#549)
    host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })

    // Synchronize HudManager via HudModel
    host.hudModel.syncFromWorld()
  }

  host.drainWorldSoundRequests()

  for (const listener of host.eventListeners) {
    listener(ev)
  }
}

export function syncAudioSkillPacks(host: SessionEventProcessorHost): void {
  if (host.hudManager?.tradeHallMode) return
  const classes: Array<number | string> = []
  const selfClass = host.world.self.charClass
  if (selfClass !== null && selfClass >= 0 && selfClass <= 6) {
    classes.push(selfClass)
  }
  for (const unit of host.world.getUnitsByType('player')) {
    if (unit.classId >= 0 && unit.classId <= 6 && !classes.includes(unit.classId)) {
      classes.push(unit.classId)
    }
  }
  for (const member of host.world.party.values()) {
    const mClass = member.charClass
    if (mClass !== undefined && mClass >= 0 && mClass <= 6 && !classes.includes(mClass)) {
      classes.push(mClass)
    }
  }
  if (classes.length > 0) {
    void host.audioRuntime?.preloadSkillPacksForClasses(classes)
  }
}

export function drainWorldSoundRequests(
  host: Pick<SessionEventProcessorHost, 'world' | 'audioRuntime' | 'resolveTargetUnitWorldPos'> & {
    readonly predictor?: LocalMovementPredictor | undefined
    readonly hudManager?: SessionEventProcessorHost['hudManager'] | undefined
  },
): void {
  const reqs = host.world.drainWorldSoundRequests()
  if (reqs.length === 0 || host.hudManager?.tradeHallMode) return
  const runtime = host.audioRuntime
  const predSnap = host.predictor?.getSnapshot()
  const selfPos = host.world?.self
  const listenerPos = {
    x: predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : (selfPos?.x ?? 0),
    y: predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : (selfPos?.y ?? 0),
  }
  const toRelPos = (
    worldX: number | undefined,
    worldY: number | undefined,
    soundId = 0,
  ): { readonly x?: number; readonly y?: number } => {
    if (worldX === undefined || worldY === undefined) return {}
    if (listenerPos.x === 0 && listenerPos.y === 0) {
      return { x: Math.round(worldX), y: Math.round(worldY) }
    }
    return unitSoundPosition113c(
      { x: worldX, y: worldY },
      listenerPos,
      soundId,
    )
  }
  for (const req of reqs) {
    if (req.kind === 'skill-cast' && req.skillId !== undefined) {
      const rel = toRelPos(req.x, req.y)
      runtime?.onSkillCastStart({
        skillId: req.skillId,
        ...(req.charclass !== undefined ? { charclass: req.charclass } : {}),
        ...(req.unitId !== undefined ? { unitId: req.unitId } : {}),
        ...(req.unit !== undefined ? { unit: req.unit } : {}),
        ...rel,
        ...(req.local !== undefined ? { local: req.local } : {}),
      })
      continue
    }
    if (req.kind === 'skill-keyframe' && req.skillId !== undefined) {
      const rel = toRelPos(req.x, req.y)
      runtime?.onAnimKeyframe({
        skillId: req.skillId,
        flag: req.flag ?? 1,
        ...(req.doSoundId !== undefined ? { doSoundId: req.doSoundId } : {}),
        ...(req.weaponSoundId !== undefined ? { weaponSoundId: req.weaponSoundId } : {}),
        ...rel,
        ...(req.local !== undefined ? { local: req.local } : {}),
      })
      continue
    }
    if (req.kind === 'missile-spawn' && req.missileId !== undefined) {
      const rel = toRelPos(req.x, req.y)
      runtime?.onMissileSpawn({
        missileId: req.missileId,
        ...(req.entityId !== undefined ? { entityId: req.entityId } : {}),
        ...rel,
      })
      continue
    }
    if (req.kind === 'missile-tick' && req.entityId !== undefined) {
      const rel = toRelPos(req.x ?? 0, req.y ?? 0)
      runtime?.onMissileTick({
        entityId: req.entityId,
        x: rel.x ?? 0,
        y: rel.y ?? 0,
      })
      continue
    }
    if (req.kind === 'missile-destroy' && req.entityId !== undefined) {
      runtime?.onMissileDestroy({ entityId: req.entityId })
      continue
    }
    if (req.kind === 'missile-impact' && req.missileId !== undefined) {
      const rel = toRelPos(req.x, req.y)
      runtime?.onMissileImpact({
        missileId: req.missileId,
        ...(req.entityId !== undefined ? { entityId: req.entityId } : {}),
        ...rel,
        ...(req.prog !== undefined ? { prog: req.prog } : {}),
      })
      continue
    }
    if (req.kind === 'speech-stop' || req.kind === 'npc-cancel') {
      runtime?.stopSpeech()
      continue
    }
    if (req.kind === 'unit-sounds-detach') {
      if (req.unit !== undefined) {
        runtime?.detachUnitSounds(
          {
            unitType: req.unit.unitType,
            id: req.unit.id,
            ...(req.unit.isLocalPlayer !== undefined ? { isLocalPlayer: req.unit.isLocalPlayer } : {}),
          },
          Boolean(req.forceStop),
        )
      }
      continue
    }
    if (req.kind === 'unit-loop-stop') {
      if (req.unit !== undefined) {
        runtime?.stopUnitLoopSound({
          unitType: req.unit.unitType,
          id: req.unit.id,
        })
      }
      continue
    }
    if (req.kind === 'unit-sound-stop' || req.kind === 'skill-cast-stop') {
      const isLocalStop = Boolean(req.local ?? req.unit?.isLocalPlayer)
      const unitRef =
        req.unit ??
        (req.unitId !== undefined ? { unitType: 'player' as const, id: req.unitId } : undefined)
      const stopSid =
        req.soundId !== undefined && req.soundId > 0
          ? req.soundId
          : req.skillId === 151
            ? 2531
            : 0
      if (stopSid > 0) {
        if (unitRef !== undefined) {
          const stopped =
            runtime?.stopUnitSound(
              {
                unitType: unitRef.unitType,
                id: unitRef.id,
                ...(isLocalStop ? { isLocalPlayer: true } : {}),
              },
              stopSid,
            ) ?? 0
          if (stopped === 0 && isLocalStop) {
            runtime?.stopSoundById?.(stopSid)
          }
        } else {
          runtime?.stopSoundById?.(stopSid)
        }
      }
      runtime?.skillSounds.onSkillCastStop(req)
      continue
    }
    if (req.muteBgmDurationTicks !== undefined && req.muteBgmDurationTicks > 0) {
      runtime?.muteBgmForTicks(req.muteBgmDurationTicks, req.resumeBlock !== false)
    }
    const stingerScheduleOpts =
      req.stingerDelayTicks !== undefined ||
      req.stingerDurationTicks !== undefined ||
      req.resumeBlock !== undefined
        ? {
            ...(req.stingerDelayTicks !== undefined ? { delayTicks: req.stingerDelayTicks } : {}),
            ...(req.stingerDurationTicks !== undefined ? { durationTicks: req.stingerDurationTicks } : {}),
            ...(req.resumeBlock !== undefined ? { resumeBlock: req.resumeBlock } : {}),
          }
        : undefined
    const hasStinger =
      req.stingerSoundId !== undefined &&
      req.stingerSoundId >= 4685 &&
      req.stingerSoundId <= 4698
    if (req.speechSoundId !== undefined && req.speechSoundId > 0) {
      if (
        req.eventCode === 18 &&
        (Boolean(host.hudManager?.worldPanels.npcSpeech) ||
          Boolean(host.hudManager?.worldPanels.npcMenu) ||
          host.world.npcInteraction.npcId !== null)
      ) {
        if (hasStinger) {
          runtime?.playQuestStinger(req.stingerSoundId!, stingerScheduleOpts)
        }
        continue
      }
      // 0x6FAD3200 / 0x6FAD3F20: preserve delayTicks, unit attachment, and a2 flag when calling playSpeech!
      const spUnit = req.unit
      const spLocal =
        req.local ??
        spUnit?.isLocalPlayer ??
        (spUnit !== undefined &&
          unitTypeToId(spUnit.unitType) === 0 &&
          (spUnit.id === host.world.selfId || host.world.selfId === 0))
      const speechPlayOpts = {
        ...(spUnit !== undefined
          ? {
              unit: {
                unitType: spUnit.unitType,
                id: spUnit.id,
                x: req.x ?? spUnit.x ?? 0,
                y: req.y ?? spUnit.y ?? 0,
                ...(spLocal ? { isLocalPlayer: true } : {}),
              },
            }
          : {}),
        ...(req.x !== undefined ? { x: req.x } : {}),
        ...(req.y !== undefined ? { y: req.y } : {}),
        ...(spLocal !== undefined ? { local: spLocal, isLocalPlayer: spLocal } : {}),
        ...(req.volumeOverride !== undefined || req.volume !== undefined
          ? { volume: req.volumeOverride ?? req.volume }
          : {}),
        ...(req.a2 !== undefined ? { a2: req.a2 } : {}),
      }
      if (hasStinger && req.delayTicks !== undefined && req.delayTicks > 0) {
        // D2Client.dll 0x6FAD32A9..0x6FAD3470 -> 0x6FAF5570 -> 0x6FAF57D3..0x6FAF5813:
        // record CJK subtitle immediately (`0x6FAD3460`), and schedule delayed quest monologue
        // inside MusicTick with `!IsUnitDead(gpPlayer)` guard.
        const speechSid = req.speechSoundId
        if (req.cjkSubtitleCode !== undefined) {
          runtime?.recordCjkSubtitle(req.cjkSubtitleCode, speechSid)
        }
        runtime?.playQuestStinger(req.stingerSoundId!, {
          ...stingerScheduleOpts,
          speechId: speechSid,
          speechDelayTicks: req.delayTicks,
          enableSpeech: true,
          onOverrideSpeech: (sid) => {
            runtime?.playSpeech(sid, speechPlayOpts)
          },
        })
        continue
      }
      if (hasStinger) {
        runtime?.playQuestStinger(req.stingerSoundId!, stingerScheduleOpts)
      }
      if (req.cjkSubtitleCode !== undefined) {
        runtime?.recordCjkSubtitle(req.cjkSubtitleCode, req.speechSoundId)
      }
      runtime?.playSpeech(req.speechSoundId, {
        ...speechPlayOpts,
        ...(req.delayTicks !== undefined ? { delayTicks: req.delayTicks } : {}),
      })
      continue
    }
    if (hasStinger) {
      runtime?.playQuestStinger(req.stingerSoundId!, stingerScheduleOpts)
    }
    const soundId = req.soundId
    if (soundId === undefined || soundId <= 0) continue
    if (soundId >= 4685 && soundId <= 4698) {
      if (req.stingerSoundId === undefined) {
        runtime?.playQuestStinger(soundId, stingerScheduleOpts)
      }
      continue
    }
    const volume = req.volumeOverride ?? req.volume
    if (req.unit !== undefined) {
      const uTypeId = unitTypeToId(req.unit.unitType)
      const isLocalPlayer =
        req.unit.isLocalPlayer ??
        (uTypeId === 0 && (req.unit.id === host.world.selfId || host.world.selfId === 0))
      const livePos = host.resolveTargetUnitWorldPos(req.unit.unitType, req.unit.id)
      const fallbackX = req.x ?? req.unit.x ?? 0
      const fallbackY = req.y ?? req.unit.y ?? 0
      const unitX = livePos?.x ?? fallbackX
      const unitY = livePos?.y ?? fallbackY
      const unitRef = req.unit
      const existedInWorld =
        isLocalPlayer || host.world.getUnit(unitRef.unitType, unitRef.id) !== undefined
      const playOpts = {
        unit: {
          unitType: unitRef.unitType,
          id: unitRef.id,
          x: unitX,
          y: unitY,
          isLocalPlayer,
          getPos: () => {
            if (existedInWorld && !isLocalPlayer && !host.world.getUnit(unitRef.unitType, unitRef.id)) {
              return null
            }
            const p = host.resolveTargetUnitWorldPos(unitRef.unitType, unitRef.id)
            return p ?? { x: unitX, y: unitY }
          },
        },
        x: unitX,
        y: unitY,
        ...(req.local !== undefined ? { local: req.local } : {}),
        ...(req.delayTicks !== undefined ? { delayTicks: req.delayTicks } : {}),
        ...(volume !== undefined ? { volume } : {}),
      }
      if (req.kind === 'unit-loop-start') {
        runtime?.startUnitLoopSound(soundId, playOpts)
      } else {
        runtime?.playSound(soundId, playOpts)
      }
    } else {
      const rel = req.local ? {} : toRelPos(req.x, req.y, soundId)
      const noUnitOpts = {
        ...rel,
        ...(req.local !== undefined ? { local: req.local } : {}),
        ...(req.delayTicks !== undefined ? { delayTicks: req.delayTicks } : {}),
        ...(volume !== undefined ? { volume } : {}),
      }
      if (req.kind === 'unit-loop-start' && runtime?.startUnitLoopSound) {
        runtime.startUnitLoopSound(soundId, noUnitOpts)
      } else {
        runtime?.playSound(soundId, noUnitOpts)
      }
    }
  }
}

export function resolveTargetUnitWorldPos(
  host: Pick<SessionEventProcessorHost, 'world' | 'predictor' | 'interpolator'>,
  unitType: UnitType,
  unitId: number,
): { readonly x: number; readonly y: number } | null {
  const targetTypeId = unitTypeToId(unitType)
  const isTargetLocalPlayer =
    targetTypeId === 0 && (unitId === host.world.selfId || host.world.selfId === 0)
  if (isTargetLocalPlayer) {
    const predSnap = host.predictor.getSnapshot()
    if (predSnap.x !== 0 || predSnap.y !== 0) {
      return { x: predSnap.x, y: predSnap.y }
    }
    if (host.world.self.x !== 0 || host.world.self.y !== 0) {
      return { x: host.world.self.x, y: host.world.self.y }
    }
  } else if (targetTypeId !== 1) {
    const targetInterp = host.interpolator.getEntityState(targetTypeId, unitId)
    if (targetInterp && (targetInterp.x !== 0 || targetInterp.y !== 0)) {
      return { x: targetInterp.x, y: targetInterp.y }
    }
  }
  const targetUnit = host.world.getUnit(unitType, unitId)
  if (targetUnit && (targetUnit.x !== 0 || targetUnit.y !== 0)) {
    return { x: targetUnit.x, y: targetUnit.y }
  }
  return null
}

/**
 * Applies L2 movement/facing side effects for a non-triggered S2C `0x4C`/`0x4D` `SkillCast` event
 * (stopping local prediction and forwarding `unit.targetDirection` after L3 `applySkillCastToUnit`).
 * Called synchronously when `deferUnitPackets113c` is false, or from `ClientWorld.onQueuedUnitPacketDrained`
 * at the end of the unit's 25 Hz tick when deferred onto `unit.queuedPackets` (`unit+0xd8`, `0x6fb5c630`).
 */
export function applySkillCastSessionSideEffects(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'SkillCast' }>,
): void {
  const raw = ev as any
  if (raw.triggered === true) return
  const actorType: UnitType =
    raw.caster?.unitType ??
    raw.actor?.unitType ??
    raw.unit?.unitType ??
    (raw.kind === 'monsterAttack' ? 1 : (raw.unitType ?? raw.attackerType ?? 0))
  const actorTypeId = unitTypeToId(actorType)
  if (actorTypeId === 3) return // 0x73 missile cast carries no actor locomotion change
  const skillId = Number(raw.skillId ?? raw.skill ?? raw.attackType ?? 0)
  if (!isSkillsTxtRow113c(skillId)) return
  const actorId = Number(
    raw.caster?.id ??
      raw.actor?.id ??
      raw.unit?.id ??
      raw.monsterId ??
      raw.unitId ??
      raw.attackerId ??
      (host.world.selfId || 1),
  )
  const unit = host.world.getUnit(actorType, actorId)
  if (!unit || unit.dead) return
  const isLocalPlayer =
    actorTypeId === 0 && (actorId === host.world.selfId || host.world.selfId === 0)
  if (isLocalPlayer) {
    host.predictor.stop()
    host.predictor.setTargetDirection(unit.targetDirection, false)
  } else if (actorTypeId === 0) {
    host.interpolator.setEntityTargetDirection(
      actorTypeId,
      actorId,
      unit.targetDirection,
      false,
    )
  }
}
