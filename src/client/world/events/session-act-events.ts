/**
 * Session lifecycle, act load/unload, UI open, room reveal/hide, portal, and save-chunk event handlers.
 */

import { mapD2gs0xB4ReasonToErrorCode113c } from '../../../netproto/index.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { makeUnitKey } from '../client-unit.ts'
import { addLocalSystemMessageImpl } from '../world-chat-social.ts'
import { getPortalLevelBit113c, type ClientWorldInternal } from '../world-skill-state-tables.ts'
import type { ServerEventOf } from './event-types.ts'
import {
  clearUnitDeadFlag0x6FB56210,
  findRosterEntry0x6FB4D630,
  RED_TEXT,
} from './shared-unit-helpers.ts'

const ARTISAN_REFUSALS: Readonly<Record<number, string>> = { 154: "Charsi can't imbue that item.", 511: "Larzuk can't add sockets to that item.", 512: "Anya can't personalize that item." }

const ITEM_ACCEPT_WINDOWS_113C = new Set<string>(['orifice', 'imbue', 'add_sockets', 'personalize'])

const MAX_SAVE_CHUNK_FILE_BYTES = 1024 * 1024

/**
 * 1.13c `D2Client.dll 0x6fb5c55c..0x6fb5c5b6` (`SaveCharacterD2S`): validates `.d2s` header magic
 * `0xAA55AA55` and minimum length (`0x82` for version `<= 0x5B`, `0x14F` for newer versions), returning
 * the `u16` character flags/progression word (`+0x18` for `version <= 0x5B`, `+0x24` for `version > 0x5B`)
 * written to `WORD [pGameInfo + 0x1EB]`, or `null` when invalid.
 */
export function extractD2sCharacterFlagsWord0x6FB5C530(buf: Uint8Array): number | null {
  if (buf.byteLength < 8) return null
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (dv.getUint32(0, true) !== 0xaa55aa55) return null
  const version = dv.getUint32(4, true)
  const isLegacy = version <= 0x5b
  const minLen = isLegacy ? 0x82 : 0x14f
  if (buf.byteLength < minLen) return null
  return dv.getUint16(isLegacy ? 0x18 : 0x24, true)
}

export function handleGameLogonSuccess(world: ClientWorldInternal): void {
  // S2C 0x02 (D2Client.dll 0x6fb5c4f0): sends C2S 0x6B in session layer and increments counters [0x6fbcc4e0]/[0x6fbcc4e8];
  // does NOT mutate loading flags.
  world._gameLogonSuccessCount++
}

export function handleCompressionInfo(world: ClientWorldInternal, ev: ServerEventOf<'CompressionInfo'>): void {
  // S2C 0xAF (D2Client.dll 0x6fb5d450 -> 0x6fb5d46a): sets connection flag [0x6fbcc39c] = 1;
  // does NOT mutate loading flags.
  world._serverConnected = true
  world._compressionMode = ev.compressionMode & 0xff
}

export function handleGameLogonAck(world: ClientWorldInternal, ev: ServerEventOf<'GameLogonAck'>): void {
  if (ev.difficulty === 0 || ev.difficulty === 1 || ev.difficulty === 2) {
    world.difficulty = ev.difficulty
  }
}

export function handleGameFlags(world: ClientWorldInternal, ev: ServerEventOf<'GameFlags'>): void {
  // S2C 0x01 (D2Client.dll 0x6fb5fa90): writes difficulty [0x6fbcc390], expansion [0x6fbc9854],
  // ladder [0x6fbc9858], raw 32-bit arenaFlags [0x6fb9264c], then tail-calls InitUI (0x6fb73540).
  world.difficulty = ev.difficulty
  world.hardcore = ev.hardcore
  world.expansion = ev.expansion
  // D2Client.dll 0x6FACDAAC..0x6FACDABB: the Quest Log act-5 guard needs both the client
  // capability (call at 0x6FACDAAC) and this game flag ([0x6FBC9854]).
  world._questLog.expansion = world.clientExpansion && ev.expansion
  world.ladder = ev.ladder
  world.arenaFlags = (ev.arenaFlags ?? (ev.hardcore ? 0x0800 : 0)) >>> 0
  world._gameFlagsInitUiSeq++
}

export function handleLoadAct(world: ClientWorldInternal, ev: ServerEventOf<'LoadAct'>): void {
  world._deadSoundUnitIds.clear()
  const prevAreaId = world.areaId
  if (prevAreaId !== 0 && prevAreaId !== ev.areaId) {
    world._waypointOpen = false
    world._waypointUnitId = null
    world.pruneNonSelfUnitsOnAreaTransition()
  }
  world.act = ev.act
  world.mapSeed = ev.mapSeed >>> 0
  world.areaId = ev.areaId
  world._hasLoadedAct = true
  if (world.selfId !== 0 && world._units.has(makeUnitKey('player', world.selfId))) {
    const portalBit = getPortalLevelBit113c(ev.areaId)
    if (portalBit !== 0) {
      world._self.portalFlags = (world._self.portalFlags | portalBit) >>> 0
    }
  }
  if (world._questLog.pendingEclipse) {
    // D2Client.dll 0x6faf3fd6..0x6faf401f: apply deferred Tainted Sun eclipse ([0x6fbcc400])
    // only when loading Act II (`cmp bl, 0x1`), while unconditionally clearing the flag on any LoadAct.
    world._questLog.pendingEclipse = false
    if ((ev.act & 0xff) === 1) {
      world._environmentState = { cycleIndex: 5, ticks: 0, eclipse: true }
      world._environmentOverrideSeq++
    }
  }
  world._collisionRevision++
  if (ev.objectSeed !== undefined) {
    world.objectSeed = ev.objectSeed >>> 0
  }
  world._awaitingArtisanConfirmNpcId = null
  world._pendingQuestObjectInteract = null
  world._itemAcceptState = 0
  world._inventoryMode = 0
  world._pre0x28WantsInteractUnitId = null
  world._standaloneObjectBanner = null
  world._objectSpeechDialog = null
  world._npcInteraction = {
    npcId: null,
    window: 'none',
    activeWindow: 'none',
    stashOpen: false,
    cubeOpen: false,
  }
  world._s2cReplayShopOpen = false
  world._containers.clearShop()
  if (!world._isSelfDead || world._self.maxLife === 0 || world._self.life > 0 || world._self.stats.get(6) > 0) {
    world._isSelfDead = false
    world._self.isDead = false
    if (world.selfId !== 0) {
      const selfUnit = world._units.get(makeUnitKey('player', world.selfId))
      if (selfUnit) {
        if (selfUnit.lifePct <= 0) {
          selfUnit.lifePct =
            world._self.maxLife > 0 && world._self.life > 0
              ? Math.max(1, Math.round((world._self.life / world._self.maxLife) * 128))
              : 128
        }
        if (
          isTownLevel(world.areaId) ||
          selfUnit.mode === 0 ||
          selfUnit.mode === 17 ||
          selfUnit.mode === 10
        ) {
          selfUnit.mode = isTownLevel(world.areaId) ? 5 : 1
          clearUnitDeadFlag0x6FB56210(selfUnit)
        } else if ((selfUnit.flags & 0x10000) !== 0) {
          clearUnitDeadFlag0x6FB56210(selfUnit)
        }
        world._self.mode = selfUnit.mode
      }
    }
  }
  world.syncPlayerTownModes()
}

export function handleLoadComplete(world: ClientWorldInternal): void {
  // S2C 0x04 LoadDone (D2Client.dll 0x6fb5dfe0): [0x6fbcc3a0]=1, [0x6fbcc3a8]=0, gfx refresh (0x6fb1d1c0),
  // and zero pPlayerData+0x150..+0x15C pending interaction/queued skill fields.
  world.loading = false
  world._unloading = false
  world._unloadStartedAtMs = null
  world._loadDoneSeq++
  world._pendingQuestObjectInteract = null
  world._pendingMeleeAttack = null
}

export function handleEnvironmentSync(world: ClientWorldInternal, ev: ServerEventOf<'EnvironmentSync'>): void {
  world._environmentState = {
    cycleIndex: ev.cycleIndex,
    ticks: ev.ticks,
    eclipse: ev.eclipse,
  }
  world._environmentOverrideSeq++
}

export function handleUnloadComplete(world: ClientWorldInternal, nowMs?: number): void {
  // S2C 0x05 UnloadDone (D2Client.dll 0x6fb5cb70): WeatherFree (session layer), [0x6fbcc3a0]=0,
  // [0x6fbcc3a8]=1, record GetTickCount() -> [0x6fbc9884] for 180s act-unload watchdog.
  world.loading = true
  world._unloading = true
  world._hasLoadedAct = false
  world._unloadStartedAtMs = world.resolveEventNowMs(nowMs)
  world._pendingQuestObjectInteract = null
  world._pendingMeleeAttack = null
  world._itemAcceptState = 0
  world._inventoryMode = 0
  world._pre0x28WantsInteractUnitId = null
  world._standaloneObjectBanner = null
  world._objectSpeechDialog = null
}

export function handleGameLogout(world: ClientWorldInternal, ev: ServerEventOf<'GameLogout'>): void {
  world.loading = false
  world._unloading = false
  world._unloadStartedAtMs = null
  world._serverConnected = false
  world._pendingQuestObjectInteract = null
  world._pendingMeleeAttack = null
  if (ev.reason !== undefined) {
    world._lastLogoutReason = ev.reason >>> 0
    world._lastLogoutErrorCode = mapD2gs0xB4ReasonToErrorCode113c(ev.reason)
  }
}

export function handleCanGoToAct(_world: ClientWorldInternal): void {
  // S2C 0x61 PlayCutscene (D2Client.dll 0x6fb5f940 -> 0x6fb399a0): plays cinematic 0..7,
  // sends C2S 0x48 in L2, and leaves game on index 7; NEVER unlocks act-travel permissions.
}

export function handleOpenUi(world: ClientWorldInternal, ev: ServerEventOf<'OpenUi'>): void {
  // D2Client.dll 0x6fb5f980 -> 0x6fb50250 (jump table 0x6fb50300):
  // - 0 (0x6fb50264): set mode=0, [0x6fbbb21c]=unitId, open item-accept orifice UI (0x6fb4ff70).
  // - 1 (0x6fb502cf): close item-accept UI ONLY (0x6fb4f9e0); does NOT end NPC interaction.
  // - 4 (0x6fb5027b): set [0x6fbbb214]=2, destroy/null wait widget [0x6fbbb224]=0.
  // - 5 (0x6fb5029e): unconditionally D2Common.#10466(pInv, NULL) clearCursor BEFORE checking extra;
  //                   play sound (extra != 0 ? 5 : 3); then jump to 0x6fb4f9e0 (close UI only).
  // - 6, 7 (0x6fb502d4): close item-accept UI (0x6fb4f9e0) AND end NPC interaction (0x6faf8150).
  const closeItemAcceptOnly0x6FB4F9E0 = () => {
    world._itemAcceptState = 0
    world._awaitingArtisanConfirmNpcId = null
    world._pendingQuestObjectInteract = null
    if (world._inventoryMode === 0x13) {
      world._inventoryMode = 0
    }
    const curW = world._npcInteraction.window
    const curAw = world._npcInteraction.activeWindow ?? curW
    world._npcInteraction = {
      ...world._npcInteraction,
      window: ITEM_ACCEPT_WINDOWS_113C.has(curW) ? 'none' : curW,
      activeWindow: ITEM_ACCEPT_WINDOWS_113C.has(curAw) ? 'none' : curAw,
    }
  }
  if (ev.uiId === 0) {
    world._itemAcceptState = 1
    world._itemAcceptTargetUnitId = ev.unitId >>> 0
    world._inventoryMode = 0x13
    world._pendingQuestObjectInteract = null
    world._npcInteraction = {
      ...world._npcInteraction,
      npcId: ev.unitId > 0 ? ev.unitId : world._npcInteraction.npcId,
      unitType: 2,
      window: 'orifice',
      activeWindow: 'orifice',
    }
  } else if (ev.uiId === 1) {
    closeItemAcceptOnly0x6FB4F9E0()
  } else if (ev.uiId === 4) {
    world._itemAcceptState = 2
    world._awaitingArtisanConfirmNpcId = null
    world._pendingQuestObjectInteract = null
  } else if (ev.uiId === 5) {
    // Unconditionally clear cursor item (D2Common.#10466) before inspecting `extra` (0x6fb5029e..0x6fb502ab).
    world._containers.clearCursor()
    world.pushSoundRequest({ soundId: (ev.extra ?? 0) !== 0 ? 5 : 3 })
    closeItemAcceptOnly0x6FB4F9E0()
  } else if (ev.uiId === 6) {
    // D2Client.dll 0x6FB502D4..0x6FB502D9: S2C 0x58 action 6 unconditionally closes UI 0x0E
    // (0x6FB4F9E0) and ends NPC interaction (0x6FAF8150); never opens an artisan panel.
    world._itemAcceptState = 0
    if (world._inventoryMode === 0x13) world._inventoryMode = 0
    world._awaitingArtisanConfirmNpcId = null
    world._pendingQuestObjectInteract = null
    world._npcInteraction = {
      ...world._npcInteraction,
      npcId: null,
      infoNpcId: null,
      window: 'none',
      activeWindow: 'none',
    }
  } else if (ev.uiId === 7) {
    // D2Client.dll 0x6FB502D4..0x6FB502D9: S2C 0x58 action 7 unconditionally closes UI 0x0E
    // (0x6FB4F9E0) and ends NPC interaction (0x6FAF8150); never opens an artisan panel.
    const refusedBy = world._awaitingArtisanConfirmNpcId === null ? undefined : world.getUnit('monster', world._awaitingArtisanConfirmNpcId)?.classId
    const refusal = refusedBy === undefined ? undefined : ARTISAN_REFUSALS[refusedBy]
    if (refusal !== undefined) addLocalSystemMessageImpl.call(world, refusal, RED_TEXT)
    world._itemAcceptState = 0
    if (world._inventoryMode === 0x13) world._inventoryMode = 0
    world._awaitingArtisanConfirmNpcId = null
    world._pendingQuestObjectInteract = null
    world._npcInteraction = {
      ...world._npcInteraction,
      npcId: null,
      infoNpcId: null,
      window: 'none',
      activeWindow: 'none',
    }
  } else if (ev.uiId === 8) {
    world._itemAcceptState = 1
    world._inventoryMode = 0x13
    world._npcInteraction = {
      ...world._npcInteraction,
      npcId: ev.unitId > 0 ? ev.unitId : world._npcInteraction.npcId,
      window: 'personalize',
      activeWindow: 'personalize',
    }
  }
}

export function handleRoomReveal(world: ClientWorldInternal, ev: ServerEventOf<'RoomReveal'>): void {
  world._revealedRooms.add(`${ev.areaId}:${ev.tileX}:${ev.tileY}`)
  if (ev.roomSeed !== undefined) {
    world.setRevealedRoomSeed(
      ev.areaId,
      ev.tileX,
      ev.tileY,
      ev.roomSeed,
      ev.tileX * 5,
      ev.tileY * 5,
      (ev.tileW ?? 8) * 5,
      (ev.tileH ?? 8) * 5,
      true,
    )
  }
  world._revealedAreaIdsCache = null
  world._collisionRevision++
  if (
    ev.areaId > 0 &&
    (world.areaId === 0 || !world.getRevealedAreaIds().includes(world.areaId))
  ) {
    world.areaId = ev.areaId
    world.syncPlayerTownModes()
  } else if (world._self.x !== 0 || world._self.y !== 0) {
    const roomAreaId = world.resolveAreaFromRevealedRooms(world._self.x, world._self.y)
    if (roomAreaId > 0 && roomAreaId !== world.areaId) {
      world.areaId = roomAreaId
      world.syncPlayerTownModes()
    }
  }
}

export function handleRoomHide(world: ClientWorldInternal, ev: ServerEventOf<'RoomHide'>): void {
  const roomKey = `${ev.areaId}:${ev.tileX}:${ev.tileY}`
  const seededRoom = world._revealedRoomSeeds.get(roomKey)
  world._revealedRooms.delete(roomKey)
  world._revealedRoomSeeds.delete(roomKey)
  world._revealedAreaIdsCache = null
  world._collisionRevision++
  world.pruneUnitsInHiddenRoom(ev.tileX, ev.tileY, seededRoom?.subW, seededRoom?.subH)
  if (world.areaId > 0 && ev.areaId === world.areaId && world._revealedRooms.size > 0) {
    const revealedAreas = world.getRevealedAreaIds()
    if (!revealedAreas.includes(world.areaId)) {
      const roomAreaId =
        world.resolveAreaFromRevealedRooms(world._self.x, world._self.y) ||
        (revealedAreas[0] ?? 0)
      if (roomAreaId > 0 && roomAreaId !== world.areaId) {
        world.areaId = roomAreaId
        world.syncPlayerTownModes()
      }
    }
  }
}

export function handlePortal(world: ClientWorldInternal, ev: ServerEventOf<'Portal'>): void {
  const localId = Number(ev.localId ?? ev.portalId ?? 0) >>> 0
  if (ev.source === 0x60) {
    // S2C 0x60 TownPortalState (7B, D2Client.dll 0x6fb5d2f0 -> 0x6fad47a0):
    // - Requires non-null gpPlayer ([0x6fbcbbfc], 0x6fb5d303).
    // - Looks up UNIT_OBJECT localId in table[2]; requires classId 0x3B (59) or 0x3C (60).
    // - Writes pObjectData+0x04 = areaId, ORs ONLY bits 0x01|0x02 into pObjectData+0x05 (#10258/#10111).
    // - Merges into _portals without erasing ownerId/ownerName/remoteId set by 0x82.
    if (world.selfId === 0 && world._controlledUnit === null) {
      return
    }
    const obj = world.getUnit('object', localId)
    if (!obj || (obj.classId !== 0x3b && obj.classId !== 0x3c)) {
      return
    }
    const areaId = (ev.areaId ?? ev.destAreaId ?? 0) & 0xff
    const prev = world._portals.get(localId)
    const baseFlags = obj.portalFlags ?? prev?.flags ?? 0
    const nextFlags = (baseFlags | ((ev.flags ?? 0) & 0x03)) & 0xff
    obj.portalAreaId = areaId
    obj.portalFlags = nextFlags
    world._portals.set(localId, {
      ...(prev ?? { localId }),
      localId,
      areaId,
      flags: nextFlags,
    })
    return
  }
  if (ev.source === 0x82) {
    // S2C 0x82 PortalOwnership (29B, D2Client.dll 0x6fb5d160):
    // - Writes ownerName (max 15 chars, Storm.#501(..., 0x10)) to localId object's pObjectData+0x28
    //   without disturbing areaId (+0x04) or flags (+0x05); merges into _portals.
    // - If remoteId === 0xFFFFFFFF (0x6fb5d1a8), returns immediately without updating remote/roster.
    // - Otherwise writes ownerName to remoteId object + merges remoteId into _portals, and writes
    //   [roster+0x3C]=localId, [roster+0x40]=remoteId on ownerId's roster entry (0x6fb4d630).
    const ownerId = Number(ev.ownerId ?? 0) >>> 0
    const ownerName = (ev.ownerName ?? '').slice(0, 15)
    const remoteId = ev.remoteId !== undefined ? Number(ev.remoteId) >>> 0 : 0xffffffff
    const localObj = world.getUnit('object', localId)
    if (localObj) {
      localObj.portalOwnerName = ownerName
    }
    const prevLocal = world._portals.get(localId)
    world._portals.set(localId, {
      ...(prevLocal ?? { localId }),
      localId,
      ownerId,
      ownerName,
      ...(remoteId !== 0xffffffff ? { remoteId } : {}),
    })
    if (remoteId === 0xffffffff) {
      return
    }
    const remoteObj = world.getUnit('object', remoteId)
    if (remoteObj) {
      remoteObj.portalOwnerName = ownerName
    }
    const prevRemote = world._portals.get(remoteId)
    world._portals.set(remoteId, {
      ...(prevRemote ?? { localId: remoteId }),
      localId: remoteId,
      remoteId: localId,
      ownerId,
      ownerName,
    })
    const roster = findRosterEntry0x6FB4D630(world, ownerId)
    if (roster) {
      world._party.set(roster.unitId, {
        ...roster,
        portalLocalId: localId,
        portalRemoteId: remoteId,
      })
    }
    return
  }
  // Untagged synthetic Portal event: merge instead of destructively overwriting existing fields.
  const prev = world._portals.get(localId)
  const nextAreaId = ev.areaId ?? ev.destAreaId ?? prev?.areaId
  const nextFlags =
    ev.flags !== undefined
      ? ((prev?.flags ?? 0) | (ev.flags & 0x03)) & 0xff
      : prev?.flags
  const nextOwnerName = ev.ownerName !== undefined ? ev.ownerName.slice(0, 15) : prev?.ownerName
  const nextOwnerId = ev.ownerId !== undefined ? Number(ev.ownerId) >>> 0 : prev?.ownerId
  const nextRemoteId =
    ev.remoteId !== undefined && Number(ev.remoteId) >>> 0 !== 0xffffffff
      ? Number(ev.remoteId) >>> 0
      : prev?.remoteId
  const obj = world.getUnit('object', localId)
  if (obj) {
    if (nextAreaId !== undefined && (obj.classId === 0x3b || obj.classId === 0x3c)) {
      obj.portalAreaId = nextAreaId & 0xff
    }
    if (nextFlags !== undefined && (obj.classId === 0x3b || obj.classId === 0x3c)) {
      obj.portalFlags = nextFlags
    }
    if (nextOwnerName !== undefined) {
      obj.portalOwnerName = nextOwnerName
    }
  }
  world._portals.set(localId, {
    ...(prev ?? { localId }),
    localId,
    ...(nextRemoteId !== undefined ? { remoteId: nextRemoteId } : {}),
    ...(nextOwnerName !== undefined ? { ownerName: nextOwnerName } : {}),
    ...(nextOwnerId !== undefined ? { ownerId: nextOwnerId } : {}),
    ...(nextAreaId !== undefined ? { areaId: nextAreaId & 0xff } : {}),
    ...(nextFlags !== undefined ? { flags: nextFlags } : {}),
  })
}

export function handlePong(world: ClientWorldInternal, ev: ServerEventOf<'Pong'>): void {
  world.lastRttMs = ev.rttMs
}

export function handleSaveChunk(world: ClientWorldInternal, ev: ServerEventOf<'SaveChunk'>): void {
  // S2C 0xB3 SaveChunk (D2Client.dll 0x6fb5cd70..0x6fb5ce19):
  // If active buffer is null OR `isFirst` (pkt[2] !== 0), free any prior buffer, zero offset,
  // and allocate `totalSize` bytes; append `chunk` at current offset; once `offset === totalSize`,
  // commit completed payload (with 0x6fb5c55c .d2s header check) and release the active buffer.
  const totalSize = (ev.totalSize ?? 0) >>> 0
  const chunk = ev.chunk instanceof Uint8Array ? ev.chunk : new Uint8Array(0)
  if (world._saveChunkBuf === null || ev.isFirst) {
    world._saveChunkBuf = null
    world._saveChunkOffset = 0
    world._saveChunkTotalSize = 0
    if (totalSize > MAX_SAVE_CHUNK_FILE_BYTES) {
      return
    }
    world._saveChunkBuf = new Uint8Array(totalSize)
    world._saveChunkTotalSize = totalSize
    world._saveChunkOffset = 0
  }
  if (world._saveChunkOffset + chunk.byteLength > world._saveChunkBuf.byteLength) {
    // Guard against malformed overflowing chunks without retaining corrupt state.
    world._saveChunkBuf = null
    world._saveChunkOffset = 0
    world._saveChunkTotalSize = 0
    return
  }
  if (chunk.byteLength > 0) {
    world._saveChunkBuf.set(chunk, world._saveChunkOffset)
    world._saveChunkOffset += chunk.byteLength
  }
  if (world._saveChunkOffset === totalSize) {
    // D2Client.dll 0x6fb5c55c: SaveCharacter uses [0x6fbcbbd0] (actual offset), not initial alloc size.
    const completed =
      world._saveChunkOffset === world._saveChunkBuf.byteLength
        ? world._saveChunkBuf
        : world._saveChunkBuf.slice(0, world._saveChunkOffset)
    const flagsWord = extractD2sCharacterFlagsWord0x6FB5C530(completed)
    world._lastCompletedSave = completed
    world._lastCompletedSaveValidD2s = flagsWord !== null
    if (flagsWord !== null) {
      // D2Client.dll 0x6fb5c59c / 0x6fb5c5b6: write extracted u16 flags/progression to WORD [pGameInfo + 0x1EB].
      world._questLog.seedClassicEndgameFlags113c(flagsWord)
    }
    world._completedSaveSeq++
    world._saveChunkBuf = null
    world._saveChunkOffset = 0
    world._saveChunkTotalSize = 0
  }
}
