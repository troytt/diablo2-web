/**
 * Act, environment, room reveal/hide, legacy event normalization, and logout
 * `ServerEvent` handlers (`src/client/session/events/session-ev-world.ts`).
 *
 * Strict import boundary: imports only from `src/netproto/index.ts`.
 */

import {
  resolveD2gs0xB4ErrorInfo113c,
  unitTypeFromId,
  type ServerEvent,
  type UnitType,
} from '../../../netproto/index.ts'
import { Environment } from '../../../common/world/environment.ts'
import { periodOfDayToSoundEnvironTod113c } from '../../audio/sound-environ-113c.ts'
import { getTblLang } from '../../i18n/lang.ts'
import { LOAD_ACT_NO_CATCH_UP_MS } from '../../loop/logic-clock.ts'
import type { LevelRoomView, LevelView } from '../../map/level-view.ts'
import { unitSkillEventForcesLightning113c } from '../../weather/weather-controller.ts'
import { DEN_OF_EVIL_LEVEL_ID } from '../../world/quest-fx-light.ts'
import type { SessionEventProcessorHost } from '../session-context.ts'
import { buildPathRoomFromLevelView } from '../session-level-navigation.ts'
import type { LegacyServerEvent, SkillCastCompat, UnitMoveCompat } from './session-ev-types.ts'

export function normalizeLegacyServerEvent(
  host: SessionEventProcessorHost,
  rawEv: ServerEvent,
): ServerEvent {
  const evView = rawEv as ServerEvent | LegacyServerEvent
  let ev: ServerEvent = rawEv
  if (evView.type === 'PortalOwner' || evView.type === 'PortalInfo') {
    const portalId = Number(evView.portalId ?? evView.localId ?? evView.unitId ?? 0)
    const rawArea = evView.areaId ?? evView.levelId
    ev = {
      type: 'Portal',
      ...(evView.source === 0x60 || evView.source === 0x82 ? { source: evView.source } : {}),
      portalId,
      ownerId: evView.ownerId,
      ownerName: evView.ownerName,
      localId: portalId,
      remoteId: evView.remoteId,
      ...(rawArea !== undefined ? { areaId: Number(rawArea) } : {}),
      flags: evView.flags,
    }
  } else if (evView.type === 'MercAssign') {
    ev = {
      type: 'Merc',
      kind: 'assign',
      ownerId: evView.ownerId,
      mercId: evView.mercId,
      classId: evView.classId,
      nameId: evView.nameId,
      ...(evView.seed !== undefined ? { seed: evView.seed, value: evView.seed } : {}),
    }
  } else if (evView.type === 'PlayerKill') {
    ev = {
      type: 'CorpseAssign',
      ownerId: Number(evView.victimId ?? evView.ownerId ?? host.world.selfId),
      corpseId: Number(evView.corpseId ?? 0),
      assign: 1,
    }
  } else if (evView.type === 'SkillCast') {
    const rawSkill: SkillCastCompat = evView
    if (!rawSkill.caster || (rawSkill.target === undefined && rawSkill.targetX !== undefined)) {
      ev = {
        ...rawSkill,
        type: 'SkillCast',
        caster: rawSkill.caster ?? {
          unitType: rawSkill.unit?.unitType ?? rawSkill.unitType ?? 0,
          id: rawSkill.unit?.id ?? rawSkill.unitId ?? 1,
        },
        skill: Number(rawSkill.skill ?? rawSkill.skillId ?? 0),
        level: Number(rawSkill.level ?? rawSkill.skillLevel ?? 1),
        target:
          rawSkill.target ??
          (rawSkill.targetX !== undefined && rawSkill.targetY !== undefined
            ? { x: Number(rawSkill.targetX), y: Number(rawSkill.targetY) }
            : { x: 0, y: 0 }),
      }
    }
  } else if (evView.type === 'UnitMove') {
    const rawMove: UnitMoveCompat = evView
    const uType: UnitType =
      typeof rawMove.unitType === 'number'
        ? unitTypeFromId(rawMove.unitType)
        : (rawMove.unitType ?? 'player')
    const uId = Number(rawMove.id ?? rawMove.unitId ?? 0)
    const hasFrom = rawMove.from !== undefined || rawMove.currentX !== undefined
    const from = hasFrom
      ? {
          x: Number(rawMove.from?.x ?? rawMove.currentX ?? 0),
          y: Number(rawMove.from?.y ?? rawMove.currentY ?? 0),
        }
      : undefined
    const toX = Number(rawMove.to?.x ?? rawMove.targetX ?? rawMove.x ?? (from ? from.x : 0))
    const toY = Number(rawMove.to?.y ?? rawMove.targetY ?? rawMove.y ?? (from ? from.y : 0))
    ev = {
      ...rawMove,
      type: 'UnitMove',
      unitType: uType,
      id: uId,
      mode: rawMove.mode ?? 'walk',
      ...(from ? { from } : {}),
      to: { x: toX, y: toY },
    }
  }
  return ev
}

export function handleLoadActEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'LoadAct' }>,
  preApplyPendingEclipse: boolean,
): void {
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
      return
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
}

export function handleEnvironmentSyncEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'EnvironmentSync' }>,
): void {
  // S2C 0x53 (D2Client 0x6fb5e9c0): when the client act is the player's act, D2Common #10358
  // InitializeEnvironment(gpAct, GetRoom(player), cycle, ticks, eclipse), then the EnvEffect
  // refresh 0x6fb56680. The port keeps a single client act, so the act test always holds.
  if (host.world.selfId === 0) {
    // 0x6fb5e9c5 reads `player->pAct` without a null check.
    host.handleUnexpectedDisconnect(
      '0x53 EnvironmentSync before 0x59 AssignPlayer: the 1.13c handler dereferences the player unit',
    )
    return
  }
  if (!host.clientActLoaded) {
    host.handleUnexpectedDisconnect(
      '0x53 EnvironmentSync before 0x03 LoadAct: InitializeEnvironment (#10358) asserts on a null act',
    )
    return
  }
  const envLevelId =
    host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })?.areaId ?? 0
  try {
    host.environmentValue.initialize(envLevelId, ev.cycleIndex, ev.ticks, ev.eclipse)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    host.handleUnexpectedDisconnect(`0x53 EnvironmentSync rejected: ${msg}`)
    return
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
}

export function handleRoomRevealEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'RoomReveal' }>,
): void {
  if (ev.areaId > 0) {
    host.knownAreaIds.add(ev.areaId)
  }
  let revealedRoom: LevelRoomView | null = null
  let revealedView: LevelView | null = null
  if (host.mapService) {
    try {
      const res = host.mapService.onAddRoomDataPacket({
        roomX: ev.tileX,
        roomY: ev.tileY,
        areaId: ev.areaId,
      })
      revealedRoom = res.room
      revealedView = res.view
    } catch {
      // Ignore if act not yet loaded
    }
  }
  const peekedView =
    revealedView ??
    host.mapService?.peekLevelView?.(ev.areaId, 'all') ??
    (host.levelView && host.levelView.areaId === ev.areaId ? host.levelView : null)
  const roomForSeed =
    revealedRoom ??
    peekedView?.rooms.find((r) => r.tileX === ev.tileX && r.tileY === ev.tileY) ??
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
  if (roomForSeed && peekedView && roomForSeed.subW > 0 && roomForSeed.subH > 0) {
    host.world.npcMotion.upsertRoom(buildPathRoomFromLevelView(peekedView, roomForSeed))
    host.world.reapplyObjectCollisionFootprintsToExplicitRooms()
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
}

export function handleRoomHideEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'RoomHide' }>,
  preRoomHideNpcId: number | null,
  preRoomHideStashOpen: boolean,
): { readonly cancelNpcId: number | null; readonly closeStash: boolean } {
  let cancelNpcId: number | null = null
  let closeStash = false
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
    cancelNpcId = preRoomHideNpcId
    host.hudModel.cancelNpcSession(preRoomHideNpcId)
    if (host.hudManager.leftPanel === 'vendor') {
      host.hudManager.worldPanels.clearVendorShop()
      host.hudManager.hideLeftPanelFromWorld('vendor')
    }
  }
  if (preRoomHideStashOpen && !host.world.npcInteraction.stashOpen) {
    closeStash = true
    host.hudModel.closeStash()
    if (host.hudManager.leftPanel === 'stash') {
      host.hudManager.hideLeftPanelFromWorld('stash')
    }
  }
  return { cancelNpcId, closeStash }
}

export function handleUnitSkillEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'UnitSkillEvent' }>,
): void {
  // S2C 0xA3 handler 0x6fb5efb0: the packet is dropped when the caster is unknown (0x6fb5efd7);
  // the target lookup is not checked. Thunder Storm's client function (#84, 0x6fb24350) forces
  // the lightning here (see `unitSkillEventForcesLightning113c`), while `ClientWorld.apply`
  // spawns fn #84's `thunderstorm1` client missile and attaches its `lightning` overlay.
  const casterKnown = host.unitKnownByRawType(ev.caster.rawUnitType, ev.caster.id)
  const targetKnown = host.unitKnownByRawType(ev.target.rawUnitType, ev.target.id)
  if (unitSkillEventForcesLightning113c({ skill: ev.skill, casterKnown, targetKnown })) {
    host.weather.forceLightning()
  }
}

export function handleGameLogoutEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'GameLogout' }>,
): void {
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
}
