/**
 * Session Server Event Processor, Outbound Command Forwarding, & World SFX Queue Draining
 * (`src/client/session/session-event-processor.ts`).
 *
 * Thin dispatcher and barrel preserving all public session event-processing exports while
 * delegating event-family handlers to `src/client/session/events/`.
 * Strict import boundary: imports only from `src/netproto/index.ts` (never `bncs/mcp/d2gs/crypto`).
 */

import {
  getLocalLobbyProvider,
  unitTypeToId,
  type ServerEvent,
} from '../../netproto/index.ts'
import {
  HUD_DIRTY_FULL,
  HUD_DIRTY_MERC,
  HUD_DIRTY_PETS,
  HUD_DIRTY_TARGET,
  HUD_DIRTY_VITALS,
} from '../ui-model/hud-model.ts'
import type { ChatLogEntry } from '../world/client-world.ts'
import type { SessionEventProcessorHost } from './session-context.ts'
import {
  applyPersistedPlayersToCurrentGame,
  dispatchSessionCommand,
  forwardSessionCommandToAdapter,
  isSessionLocalPlayersAllowed,
  navigateSessionChatInputHistory,
  submitSessionChatInput,
} from './events/session-chat.ts'
import {
  drainWorldSoundRequests,
  syncAudioSkillPacks,
} from './events/session-ev-audio.ts'
import type {
  LegacyServerEvent,
  SkillCastCompat,
  UnitModeCompat,
} from './events/session-ev-types.ts'
import {
  handleCanGoToActEvent,
  handleChatEvent,
  handleOpenUiEvent,
  handleQuestStateEvent,
  handleTradeEvent,
  prepareTradeAndQuestOpenUiState,
} from './events/session-ev-ui.ts'
import {
  applySkillCastSessionSideEffects,
  handleLegacyInteractEvent,
  handleLifeManaEvent,
  handleProtocolSyncEvent,
  handleStatSetEvent,
  handleUnitAssignEvent,
  handleUnitModeEvent,
  handleUnitMoveEvent,
  handleUnitReassignEvent,
  handleUnitRemoveEvent,
  handleWalkVerifyEvent,
  resolveReassignWeatherArg,
  resolveTargetUnitWorldPos,
  unitKnownByRawType,
} from './events/session-ev-units.ts'
import {
  handleEnvironmentSyncEvent,
  handleGameLogoutEvent,
  handleLoadActEvent,
  handleRoomHideEvent,
  handleRoomRevealEvent,
  handleUnitSkillEvent,
  normalizeLegacyServerEvent,
} from './events/session-ev-world.ts'

export type { SessionEventProcessorHost }
export {
  applyPersistedPlayersToCurrentGame,
  applySkillCastSessionSideEffects,
  dispatchSessionCommand,
  drainWorldSoundRequests,
  forwardSessionCommandToAdapter,
  navigateSessionChatInputHistory,
  resolveReassignWeatherArg,
  resolveTargetUnitWorldPos,
  submitSessionChatInput,
  syncAudioSkillPacks,
  unitKnownByRawType,
}

function syncHudAfterServerEvent(
  host: SessionEventProcessorHost,
  ev: ServerEvent,
  preRemoveNpcCancelId: number | null,
  preRemoveStashClose: boolean,
): void {
  if (host.hudModel.inSyncBatch) {
    if (ev.type === 'RoomReveal' || ev.type === 'RoomHide') {
      const prevArea = host.lastSyncedAreaId > 0 ? host.lastSyncedAreaId : host.world.areaId
      host.pendingAreaSync = true
      if (
        host.world.areaId !== prevArea ||
        preRemoveNpcCancelId !== null ||
        preRemoveStashClose
      ) {
        host.hudModel.markDirty(HUD_DIRTY_FULL)
      } else {
        host.hudModel.markDirty(HUD_DIRTY_TARGET)
      }
    } else if (
      host.hudModel.isFastPathMonsterEvent(ev) &&
      preRemoveNpcCancelId === null &&
      !preRemoveStashClose
    ) {
      const raw = ev as { id?: number; unitId?: number; npcId?: number; npcUnitId?: number; unit?: { id?: number } }
      const targetId = raw.id ?? raw.unitId ?? raw.npcId ?? raw.npcUnitId ?? raw.unit?.id ?? null
      host.hudModel.markDirty(HUD_DIRTY_TARGET, targetId)
    } else if (
      preRemoveNpcCancelId === null &&
      !preRemoveStashClose
    ) {
      const mercPetKind = host.hudModel.isFastPathMercOrPetEvent(ev)
      if (mercPetKind !== null) {
        host.hudModel.markDirty(mercPetKind === 'merc' ? HUD_DIRTY_MERC : HUD_DIRTY_PETS)
      } else if (host.hudModel.isFastPathVitalsEvent(ev)) {
        const prevArea = host.lastSyncedAreaId > 0 ? host.lastSyncedAreaId : host.world.areaId
        host.pendingAreaSync = true
        if (host.world.areaId !== prevArea) {
          host.hudModel.markDirty(HUD_DIRTY_FULL)
        } else {
          host.hudModel.markDirty(HUD_DIRTY_VITALS)
        }
      } else {
        host.pendingAreaSync = true
        host.hudModel.markDirty(HUD_DIRTY_FULL)
      }
    } else {
      host.pendingAreaSync = true
      host.hudModel.markDirty(HUD_DIRTY_FULL)
    }
  } else if (ev.type === 'RoomReveal' || ev.type === 'RoomHide') {
    const prevArea = host.lastSyncedAreaId > 0 ? host.lastSyncedAreaId : host.world.areaId
    host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })
    if (
      host.world.areaId !== prevArea ||
      preRemoveNpcCancelId !== null ||
      preRemoveStashClose
    ) {
      host.hudModel.syncFromWorld()
    } else {
      host.hudModel.syncTargetMonsterFromWorld(ev)
    }
  } else if (
    host.hudModel.isFastPathMonsterEvent(ev) &&
    preRemoveNpcCancelId === null &&
    !preRemoveStashClose
  ) {
    host.hudModel.syncTargetMonsterFromWorld(ev)
  } else if (
    preRemoveNpcCancelId === null &&
    !preRemoveStashClose &&
    host.hudModel.isFastPathMercOrPetEvent(ev) !== null
  ) {
    host.hudModel.syncMercAndPetsFromWorld()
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
}

/**
 * Process an authoritative `ServerEvent` across `ClientWorld`, `MapService`, `AutomapView`,
 * `LocalMovementPredictor`, `RemoteEntityInterpolator`, and `HudModel`.
 */
export function handleServerEvent(host: SessionEventProcessorHost, rawEv: ServerEvent): void {
  const prevLastChatId = host.world.chatLog.at(-1)?.id ?? 0
  const ev = normalizeLegacyServerEvent(host, rawEv)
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
          rawEv.type === 'UnitMove' ? (rawEv.unitType ?? ev.unitType) : ev.unitType,
          Number(rawEv.type === 'UnitMove' ? (rawEv.id ?? rawEv.unitId ?? 1) : (ev.id ?? ev.unitId ?? 1)),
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
    const rmId = Number(ev.id ?? ev.unitId ?? 0)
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
    ev.type === 'UnitMode'
      ? host.world.getUnit(ev.unitType, Number(ev.id ?? (ev as UnitModeCompat).unitId ?? 0))
      : undefined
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
              host.hudManager.worldPanels?.activeNpcId ??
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
      prepareTradeAndQuestOpenUiState(host, ev)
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

  const postEv = ev as ServerEvent | LegacyServerEvent
  if (postEv.type === 'Interact') {
    handleLegacyInteractEvent(host, postEv)
    return
  }

  switch (ev.type) {
    case 'LoadAct':
      handleLoadActEvent(host, ev, preApplyPendingEclipse)
      break
    case 'CanGoToAct':
      handleCanGoToActEvent(host, ev)
      break
    case 'EnvironmentSync':
      handleEnvironmentSyncEvent(host, ev)
      break
    case 'OpenUi':
      handleOpenUiEvent(host, ev, preOpenUiArtisanNpcId)
      break
    case 'Chat':
      handleChatEvent(host, ev)
      break
    case 'RoomReveal':
      handleRoomRevealEvent(host, ev)
      break
    case 'RoomHide': {
      const hideRes = handleRoomHideEvent(host, ev, preRoomHideNpcId, preRoomHideStashOpen)
      preRemoveNpcCancelId = hideRes.cancelNpcId
      preRemoveStashClose = hideRes.closeStash
      break
    }
    case 'UnitAssign':
      handleUnitAssignEvent(host, ev)
      break
    case 'UnitReassign':
      handleUnitReassignEvent(host, ev, preReassignUnit !== undefined, preReassignDead, reassignWeatherArg)
      break
    case 'ProtocolSync':
      handleProtocolSyncEvent(host, ev, preSync0x16Pos)
      break
    case 'WalkVerify':
      handleWalkVerifyEvent(host, ev)
      break
    case 'StatSet':
      handleStatSetEvent(host, ev)
      break
    case 'LifeMana':
      handleLifeManaEvent(host, ev, preLifeManaDead)
      break
    case 'UnitMove':
      handleUnitMoveEvent(host, ev, preMoveUnitPos)
      break
    case 'UnitSkillEvent':
      handleUnitSkillEvent(host, ev)
      break
    case 'SkillCast': {
      const raw: SkillCastCompat = ev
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
    case 'UnitMode':
      handleUnitModeEvent(host, ev, preUnitModeDead)
      break
    case 'UnitRemove':
      preRemoveNpcCancelId = handleUnitRemoveEvent(host, ev, preRemoveNpcCancelId, preRemoveStashClose)
      break
    case 'Trade':
      handleTradeEvent(host, preApplyNpcId)
      break
    case 'QuestState':
      handleQuestStateEvent(host, ev, preApplyNpcId)
      break
    case 'StateSet':
      if (stateSetUnitKnown) {
        host.runStateSetFunctions(ev)
      }
      break
    case 'Pong':
      if (ev.rttMs !== undefined) {
        host.pingMsValue = ev.rttMs
      }
      break
    case 'LoadComplete':
      // S2C 0x04 LoadDone (D2Client.dll 0x6fb5dfe0): zero pPlayerData+0x150..+0x15C pending interaction/queued skill fields
      // and finish any active in-game Wanderer-door transition overlay (`0x6FB71580`).
      host.commandMapper.clearAllPendingInteractions()
      host.commandMapper.assists?.cancelPending?.()
      host.hudManager.finishActLoadingScreen113c?.()
      break
    case 'UnloadComplete':
      // S2C 0x05 UnloadDone (D2Client.dll 0x6fb5cb70 -> 0x6fb30220 WeatherFree): unload current act weather and clear pending interactions.
      host.weather.onUnloadDone()
      host.commandMapper.clearAllPendingInteractions()
      host.commandMapper.assists?.cancelPending?.()
      break
    case 'GameLogout':
      handleGameLogoutEvent(host, ev)
      break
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

  syncHudAfterServerEvent(host, ev, preRemoveNpcCancelId, preRemoveStashClose)

  host.drainWorldSoundRequests()

  for (const listener of host.eventListeners) {
    listener(ev)
  }
}
