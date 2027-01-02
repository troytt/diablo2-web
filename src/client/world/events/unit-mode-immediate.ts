/**
 * Immediate unit mode application (`applyUnitModeImmediateImpl`).
 */

import { map0x0DCodeToPlrMode, unitTypeFromId, type ServerEvent } from '../../../netproto/index.ts'
import { resolveUnitMonSoundRow113c } from '../../../common/audio/mon-sounds-113c.ts'
import { getItemBaseEquipMeta113c } from '../../../common/items/equip-req-113c.ts'
import { isItemInactive113c, itemTypeIsA } from '../../../common/items/item-types.ts'
import { PATHTYPE_KNOCKBACK_CLIENT, PATHTYPE_TOWARD } from '../../../common/path/index.ts'
import {
  getObjectsTxtRecord113c,
  OBJECTS_TXT_113C,
} from '../../../common/world/objects-txt-113c.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import {
  PLAYER_SOUND_TABLE_0x6FBA7694,
  resolveBlockSoundId113c,
  resolveHitClassSoundIds113c,
} from '../../audio/d2gs-play-sound-113c.ts'
import {
  computeFootstepDebounceTicks113c,
  computeFootstepVolume113c,
  resolveFootstepSoundId113c,
  resolvePlayerFootstepSoundId113c,
  resolveSndUnitIdentity113c,
} from '../../audio/footstep-113c.ts'
import { removeUnitOverlay113c } from '../bone-armor-overlays-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import {
  applyDoorSetMode0x6FAD5040,
  applyObjectUnitFlags0x6FAD5490,
  objectLitForMode,
  resetObjectAnim,
  setObjectLight,
} from '../object-light.ts'
import { updateObjectModeSound113c } from '../object-sound-113c.ts'
import { clearPredictedStates113c } from '../state-ids-113c.ts'
import { clearUnitSkSrvDoFuncFlag0x40_113c } from '../world-skill-missiles.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { getEquipSlot113c } from './shared-item-helpers.ts'
import {
  applyMonsterNoFhrHit0x6FAFE14D,
  resolveMonsterNpcLifeFromArgs113c,
  syncMonsterLifeStat6AndRoster113c,
} from './shared-monster-helpers.ts'
import {
  applyElementalHitClassOverlay0x6FADA590,
  applyShrineOperateFx,
  applyUnitDriftCheck0x6FADA1B0,
  syncShrineInit0x6FAD46F0,
} from './shared-unit-helpers.ts'
import { applyMonsterUnitModeImmediate } from './unit-mode-monster.ts'

/** `D2Client.dll 0x6fac9a0d..0x6fac9a96`: record hitClass and attach elemental overlay for player cmd `0x13`. */

function applyPlayerNoFhrHit0x6FAC9A0D(
  world: ClientWorldInternal,
  unit: ClientUnit,
  hitClass: number,
): void {
  unit.hitClass = hitClass
  if (unit.unitType !== 'player') return
  if ((hitClass & 0x0f) !== 0) {
    applyElementalHitClassOverlay0x6FADA590(world, unit, hitClass)
  }
}

/**
 * `D2Client.dll 0x6FAC9B39..0x6FAC9B5A`: player can enter `PLRMODE_BLOCK (9)` only if holding an equipped
 * shield (`INVENTORY_GetEquippedShield != NULL`) OR dual Assassin claws (`weaponClassCode == 13`, HT2).
 */
function playerCanBlock0x6FAC9B39(world: ClientWorldInternal, unit: ClientUnit): boolean {
  const isSelf = world.selfId !== 0 && unit.id === world.selfId
  const eqItems = isSelf
    ? world._containers.equipment.values()
    : (world._containers.remoteEquipmentByPlayerId.get(unit.id)?.values() ?? [])
  let hand4Type: string | undefined
  let hand5Type: string | undefined
  for (const item of eqItems) {
    const slot = getEquipSlot113c(item)
    if (slot !== 4 && slot !== 5) continue
    if (isItemInactive113c(item) || unit.deactivatedItemIds.has(item.id)) continue
    const meta = getItemBaseEquipMeta113c(item.code)
    const typeCode = meta?.type
    if (!typeCode) continue
    if (itemTypeIsA(typeCode, 'shld') || itemTypeIsA(typeCode, 'shie')) {
      return true
    }
    if (slot === 4) hand4Type = typeCode
    if (slot === 5) hand5Type = typeCode
  }
  if (hand4Type && hand5Type && itemTypeIsA(hand4Type, 'h2h') && itemTypeIsA(hand5Type, 'h2h')) {
    return true
  }
  return false
}

export function applyUnitModeImmediateImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  ev: Extract<ServerEvent, { readonly type: 'UnitMode' }>,
  nowMs?: number,
): void {
  const uId = unit.id
  if (
    unit.unitType === 'item' &&
    (ev.source === 0x0c || ev.source === 0x0d) &&
    ev.rawCmd !== undefined
  ) {
    // D2Client.dll 0x6fada786 -> 0x6fb31d30: only cmd === 2 updates mode = msg[1] and UNITFLAG_SELECTABLE (0x02).
    if (ev.rawCmd === 2) {
      const msg0 = (ev.source === 0x0c ? (ev.hitClass ?? 0) : (ev.at?.x ?? 0)) >>> 0
      const msg1 = (ev.source === 0x0c ? (ev.rawLife ?? ev.lifePct ?? 0) : (ev.at?.y ?? 0)) >>> 0
      unit.mode = msg1
      unit.flags = msg0 !== 0 ? (unit.flags | 0x02) >>> 0 : (unit.flags & ~0x02) >>> 0
    }
    return
  }
  if (
    unit.unitType === 'object' &&
    (ev.source === 0x0c || ev.source === 0x0d) &&
    ev.rawCmd !== undefined
  ) {
    // D2Client.dll 0x6fada775 -> 0x6fad5ce0 (ObjectEvent): event 3 -> 0x6fad59f0 (ObjectSetMode) + shrine/overlay/flags/sound;
    // event 0x15 -> 0x6fad4b90 (ShrineOperateEvent + 0x6fad4a70 operate sound).
    if (ev.rawCmd === 3) {
      const nextMode = ev.source === 0x0c ? (ev.rawLife ?? ev.lifePct ?? 0) : (ev.at?.y ?? 0)
      const eventFlag0cd = ev.source === 0x0c ? (ev.hitClass ?? 0) : (ev.at?.x ?? 0)
      const objRec0cd =
        Number.isInteger(unit.classId) && unit.classId >= 0 && unit.classId < OBJECTS_TXT_113C.length
          ? OBJECTS_TXT_113C[unit.classId]
          : undefined
      const maxModes0cd = objRec0cd?.lit.length ?? 8
      if (!Number.isInteger(nextMode) || nextMode < 0 || nextMode >= maxModes0cd) {
        return
      }
      const prevMode0cd = unit.mode
      let doorRes0cd: ReturnType<typeof applyDoorSetMode0x6FAD5040> | undefined
      if (objRec0cd) {
        if (objRec0cd.isDoor !== 0) {
          doorRes0cd = applyDoorSetMode0x6FAD5040(unit, objRec0cd, nextMode, eventFlag0cd, this._timeMs)
        } else {
          unit.mode = nextMode
          const nextObjFlags = applyObjectUnitFlags0x6FAD5490(
            unit.classId,
            nextMode,
            unit.objectUnitFlags ?? (unit.flags & ~0xff),
            false,
          )
          unit.objectUnitFlags = nextObjFlags
          if (unit.interactType === undefined) {
            unit.flags = nextObjFlags
          }
          setObjectLight(unit, objRec0cd, objectLitForMode(objRec0cd, nextMode))
          resetObjectAnim(unit, objRec0cd)
          syncShrineInit0x6FAD46F0(this, unit)
          const isSparkly0cd =
            unit.classId === 354 ||
            unit.classId === 355 ||
            unit.classId === 356 ||
            unit.classId === 397 ||
            unit.classId === 405 ||
            unit.classId === 406 ||
            unit.classId === 407 ||
            unit.classId === 455
          if (isSparkly0cd) {
            if (nextMode === 0) {
              if (!unit.overlays.some((o) => o.token === 'multigleam')) {
                this.attachUnitOverlay(unit, 'multigleam', true)
              }
            } else {
              removeUnitOverlay113c(unit, 'multigleam')
            }
          }
        }
        for (const snd of updateObjectModeSound113c(unit, objRec0cd)) {
          this.pushSoundRequest({
            ...(snd.kind !== undefined ? { kind: snd.kind } : {}),
            ...(snd.soundId > 0 ? { soundId: snd.soundId } : {}),
            unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
            x: unit.x,
            y: unit.y,
            ...(snd.delayTicks !== undefined ? { delayTicks: snd.delayTicks } : {}),
          })
        }
      } else {
        unit.mode = nextMode
      }
      if (prevMode0cd !== unit.mode) {
        unit.modeStartedAtMs = this._timeMs
        unit.animStartedAtMs = this._timeMs
      }
      this.updateObjectCollisionFootprint(unit, doorRes0cd?.clearCollision === true)
    } else if (ev.rawCmd === 0x15) {
      const playerId = ev.source === 0x0c ? (ev.hitClass ?? 0) : (ev.at?.x ?? 0)
      applyShrineOperateFx.call(this, unit, playerId)
    }
    return
  }
  if (unit.unitType === 'object' && ev.eventCode !== undefined && ev.eventCode !== 3) {
    // S2C 0x0E ObjectEvent 0x6fad5ce0: event 0x15 is the operate fx (0x6fad4b90; no mode change, no light).
    // Any other eventCode hits 1.13c D2Client.dll 0x6FAD5CED fatal assert (preserved per Client P0 contract).
    if (ev.eventCode === 0x15) {
      applyShrineOperateFx.call(this, unit, ev.eventFlag ?? 0)
      return
    }
    throw new RangeError(`ObjectEvent 0x6fad5ce0: event ${ev.eventCode} is not 3 or 0x15`)
  }
  // S2C 0x0E non-object units (D2Client.dll 0x6fb5f560 -> 0x6fada750):
  // passes eventCode (pkt[6]) and msg = { eventFlag (u8@7), dwParam (u32@8) } to the unit-type handler
  // instead of treating dwParam (ev.mode) as a raw PlrMode/MonMode (which threw RangeError when > 19 / > 15).
  if ((ev.source === 0x0e || ev.eventCode !== undefined) && unit.unitType !== 'object') {
    const eventCode = ev.eventCode ?? 0
    const msg0 = (ev.eventFlag ?? 0) >>> 0
    const msg1 = (ev.mode ?? 0) >>> 0
    if (unit.unitType === 'item') {
      // D2Client.dll 0x6fada786 -> 0x6fb31d30: only eventCode === 2 runs; sets mode = msg[1] (#11090)
      // and sets/clears UNITFLAG_SELECTABLE (0x02) on unit.flags from msg[0] !== 0.
      if (eventCode === 2) {
        unit.mode = msg1
        unit.flags = msg0 !== 0 ? (unit.flags | 0x02) >>> 0 : (unit.flags & ~0x02) >>> 0
      }
      return
    }
    if (unit.unitType === 'monster') {
      // D2Client.dll 0x6fada763 -> 0x6fafdc70(unit, cmd = eventCode, s = [msg0, msg1, 0, 0, 0, 0, 0]).
      if (eventCode < 0 || eventCode > 0x1d) return
      this._monsters.set(unit.id, unit)
      const wasDead0e = unit.dead
      const npcUnit =
        this.npcMotion.getUnit(uId) ??
        this.npcMotion.spawnMonster({
          unitId: unit.id,
          classId: unit.classId,
          x: unit.x,
          y: unit.y,
          mode: unit.mode,
          direction: unit.direction,
          lifePct: unit.lifePct,
          isDead: unit.dead,
          ...(unit.velocityPercent !== undefined ? { stat67: unit.velocityPercent } : {}),
        })
      const args0e: [number, number, number, number, number, number, number] = [msg0, msg1, 0, 0, 0, 0, 0]
      const life0e = resolveMonsterNpcLifeFromArgs113c(undefined, eventCode, args0e)
      if (eventCode === 0x13) {
        applyMonsterNoFhrHit0x6FAFE14D(this, unit, npcUnit, msg0 & 0xff, msg1 & 0xff)
        this.emitMonsterModeSound(unit, 13)
        if (!unit.dead) this.triggerMonsterGetHitFx(unit)
        syncMonsterLifeStat6AndRoster113c(this, unit, life0e, false)
      } else {
        this.clearUnitCastState(unit)
        this.npcMotion.executeCmd0x6FAFDC70(npcUnit, eventCode, args0e)
        this.syncClientUnitFromNpcMotion(npcUnit)
        const isDead0e = unit.dead || eventCode === 0x08 || eventCode === 0x09
        if (!wasDead0e && isDead0e) {
          unit.diedAtMs = this._timeMs
          this.triggerMonsterDeathFx(unit)
        } else if (!unit.dead && eventCode === 0x06) {
          this.triggerMonsterGetHitFx(unit)
        }
        syncMonsterLifeStat6AndRoster113c(this, unit, life0e, isDead0e)
      }
      return
    }
    if (unit.unitType === 'player') {
      // D2Client.dll 0x6fada75e -> 0x6fac9830(eventCode, unit, msg = [msg0, msg1], 1).
      if (eventCode === 0x13) {
        this.applyUnitModeImmediate(
          unit,
          {
            type: 'UnitMode',
            source: 0x0d,
            unitType: 0,
            id: unit.id,
            rawCmd: 0x13,
            at: { x: msg0, y: msg1 },
          },
          nowMs,
        )
        return
      }
      const mappedMode = map0x0DCodeToPlrMode(eventCode, isTownLevel(this.areaId))
      if (mappedMode !== undefined) {
        this.applyUnitModeImmediate(
          unit,
          {
            type: 'UnitMode',
            source: 0x0d,
            unitType: 0,
            id: unit.id,
            rawCmd: eventCode,
            mode: mappedMode,
            at: { x: msg0, y: msg1 },
          },
          nowMs,
        )
      }
      return
    }
    // UNIT_MISSILE (3) & UNIT_TILE (5): 0x6fada750 jumps directly to 0x6fada79c (no-op).
    return
  }
  if (unit.unitType === 'monster') {
    this._monsters.set(unit.id, unit)
  }
  if (
    unit.unitType === 'object' &&
    ev.mode !== undefined &&
    this._pendingQuestObjectInteract !== null &&
    this._pendingQuestObjectInteract.objectId === uId &&
    ev.mode !== this._pendingQuestObjectInteract.mode
  ) {
    this._pendingQuestObjectInteract = null
  }
  const wasDead = unit.dead
  if (ev.mode !== undefined) {
    if (unit.unitType === 'player' && (!Number.isInteger(ev.mode) || ev.mode < 0 || ev.mode > 19)) {
      return
    }
    if (
      unit.unitType === 'monster' &&
      ev.npc === undefined &&
      (!Number.isInteger(ev.mode) || ev.mode < 0 || ev.mode > 15)
    ) {
      return
    }
    if (unit.unitType === 'object') {
      const objRecMode =
        Number.isInteger(unit.classId) && unit.classId >= 0 && unit.classId < OBJECTS_TXT_113C.length
          ? OBJECTS_TXT_113C[unit.classId]
          : undefined
      const maxObjModes = objRecMode?.lit.length ?? 8
      if (!Number.isInteger(ev.mode) || ev.mode < 0 || ev.mode >= maxObjModes) {
        return
      }
    }
  }

  if (unit.unitType === 'monster') {
    applyMonsterUnitModeImmediate(this, unit, ev, uId, wasDead, nowMs)
    return
  }

  const isPlayerNoFhrHit =
    unit.unitType === 'player' && ev.rawCmd === 0x13 && ev.mode === undefined
  let effectiveNonMonMode =
    ev.mode !== undefined
      ? ev.mode
      : unit.unitType === 'player' && ev.source === 0x0c && ev.rawCmd !== undefined
        ? map0x0DCodeToPlrMode(ev.rawCmd, isTownLevel(this.areaId))
        : undefined
  // D2Client.dll 0x6FAC9871..0x6FAC9896: while player is in PLRMODE_KNOCKBACK (19), non-forced commands
  // are ignored (returning 1); forced exits snap to subtile center and reset path type.
  if (unit.unitType === 'player' && unit.mode === 19) {
    const isForcedKbExit =
      ev.source !== 0x0d ||
      ev.rawCmd === 0x08 ||
      ev.rawCmd === 0x09 ||
      ev.rawCmd === 0x14 ||
      ev.rawCmd === 0x13
    if (!isForcedKbExit) {
      return
    }
    if (!isPlayerNoFhrHit && ev.rawCmd !== 0x14) {
      unit.x = Math.trunc(unit.x)
      unit.y = Math.trunc(unit.y)
      unit.targetX = unit.x
      unit.targetY = unit.y
      unit.pathType = PATHTYPE_TOWARD
    }
  }
  // D2Client.dll 0x6FAC9B39..0x6FAC9B5A: cmd 0x12 (PLRMODE_BLOCK = 9) requires an equipped shield or
  // dual Assassin claws (weaponClassCode == 13, HT2); suppress mode 9 & block sound otherwise.
  let blockSuppressed = false
  if (
    unit.unitType === 'player' &&
    (ev.rawCmd === 0x12 || effectiveNonMonMode === 9) &&
    !playerCanBlock0x6FAC9B39(this, unit)
  ) {
    blockSuppressed = true
    effectiveNonMonMode = undefined
  }
  // D2Client.dll 0x6fac9b8d (cmd 0x08 DT): runs drift check (flag=0) BEFORE SetAnimMode(0) so dead gate doesn't skip it.
  if (ev.source === 0x0d && unit.unitType === 'player' && ev.rawCmd === 0x08 && ev.at) {
    applyUnitDriftCheck0x6FADA1B0(this, unit, ev.at.x, ev.at.y, 0)
  }
  if (isPlayerNoFhrHit) {
    // D2Client.dll 0x6fac984f & 0x6fac9a0d..0x6fac9ad1: skips mode/cast cancel and never calls SetAnimMode.
    applyPlayerNoFhrHit0x6FAC9A0D(this, unit, ev.hitClass ?? 0)
  }

  let doorSetModeRes: ReturnType<typeof applyDoorSetMode0x6FAD5040> | undefined
  if (effectiveNonMonMode !== undefined) {
    const prevObjectMode = unit.mode
    let resolvedMode = effectiveNonMonMode
    if (unit.unitType === 'player' && (resolvedMode === 1 || resolvedMode === 2)) {
      const posAreaId =
        ev.at && (ev.at.x !== 0 || ev.at.y !== 0)
          ? this.resolveAreaFromRevealedRooms(ev.at.x, ev.at.y) || this.areaId
          : this.areaId
      if (isTownLevel(posAreaId)) {
        resolvedMode = resolvedMode === 2 ? 6 : 5
      }
    }
    const now = this.resolveEventNowMs(nowMs)
    const preserveActiveCast =
      (resolvedMode === 1 || resolvedMode === 5) &&
      unit.castState !== undefined &&
      now < unit.castState.untilMs &&
      now - unit.castState.startedAtMs <= 150
    if (!preserveActiveCast) {
      if (unit.unitType === 'object' && unit.objectSoundMode === undefined) {
        unit.objectSoundMode = prevObjectMode
      }
      this.clearUnitCastState(unit)
      // D2Client.dll 0x6FADA6C0: clear UNITFLAG_SKSRVDOFUNC (0x40) on player anim mode change.
      if (unit.unitType === 'player') {
        clearUnitSkSrvDoFuncFlag0x40_113c(this, unit)
      }
      unit.mode = resolvedMode
      // D2Client.dll 0x6FADA6C0 -> 0x6FADA590: elemental hit-class overlays on player DT(0)/GH(4)/KB(19).
      if (unit.unitType === 'player' && (resolvedMode === 0 || resolvedMode === 4 || resolvedMode === 19)) {
        const plrHitClass = ev.hitClass ?? unit.hitClass ?? 0
        if (plrHitClass !== 0) {
          applyElementalHitClassOverlay0x6FADA590(this, unit, plrHitClass)
        }
      }
    }
    if (
      wasDead &&
      unit.unitType === 'player' &&
      resolvedMode !== 0 &&
      resolvedMode !== 17 &&
      (ev.lifePct === undefined || ev.lifePct > 0)
    ) {
      unit.lifePct = ev.lifePct !== undefined && ev.lifePct > 0 ? ev.lifePct : 128
    }
    const isMovingMode =
      resolvedMode === 2 ||
      resolvedMode === 3 ||
      resolvedMode === 6 ||
      resolvedMode === 19
    if (!isMovingMode) {
      unit.moveMode = 'stop'
      unit.moving = false
      unit.targetUnit = undefined
      unit.targetX = unit.x
      unit.targetY = unit.y
    }
    if (!preserveActiveCast) {
      unit.modeStartedAtMs = now
      if (unit.unitType === 'object') {
        unit.animStartedAtMs = now
      }
      unit.modeElapsedMs = 0
      if (
        unit.unitType === 'player' &&
        (resolvedMode === 4 || (resolvedMode >= 7 && resolvedMode <= 16) || resolvedMode === 18 || resolvedMode === 19)
      ) {
        // Mode 19 (knockback) resolves the GH clip with the GetBaseAnimSpeed step (0x6FD832C9).
        const speedInfo = this.resolvePlayerAnimSpeed(resolvedMode, unit.id)
        unit.modeDurationMs = speedInfo.durationMs
        unit.modeUntilMs = now + speedInfo.durationMs
        unit.animStepSpeed256 = speedInfo.stepSpeed256
        unit.animEffRate = speedInfo.effRate
      } else if (unit.unitType === 'player' && (resolvedMode === 2 || resolvedMode === 3 || resolvedMode === 6)) {
        const speedInfo = this.resolvePlayerAnimSpeed(resolvedMode, unit.id)
        unit.modeDurationMs = undefined
        unit.modeUntilMs = undefined
        unit.animStepSpeed256 = speedInfo.stepSpeed256
        unit.animEffRate = speedInfo.effRate
        if (this.selfId !== 0 && unit.id === this.selfId) {
          this._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
        }
      } else if (
        unit.unitType === 'object' &&
        resolvedMode === 1 &&
        Number.isInteger(unit.classId) &&
        unit.classId >= 0 &&
        unit.classId < OBJECTS_TXT_113C.length &&
        getObjectsTxtRecord113c(unit.classId).isDoor !== 0
      ) {
        // Doors: seed UI mode-duration timer alongside DoorAnim 0x6fad5400 tick progression.
        const objMeta = unit.objectMeta
        const opFrames = objMeta?.frameCnt?.[1] || 15
        const opDelta = objMeta?.frameDelta?.[1] || 200
        const durationMs = Math.ceil(((opFrames * 256) / opDelta) * 40)
        unit.modeDurationMs = durationMs
        unit.modeUntilMs = now + durationMs
        unit.animStepSpeed256 = opDelta
        unit.animEffRate = undefined
      } else {
        unit.modeDurationMs = undefined
        unit.modeUntilMs = undefined
        unit.animStepSpeed256 = undefined
        unit.animEffRate = undefined
      }
    }
    if (
      unit.unitType === 'object' &&
      ev.eventCode === 3 &&
      Number.isInteger(unit.classId) &&
      unit.classId >= 0 &&
      unit.classId < OBJECTS_TXT_113C.length
    ) {
      // ObjectSetMode 0x6fad59f0 on a non-door, or DoorSetMode 0x6fad5040 on a door:
      const objectRecord = getObjectsTxtRecord113c(unit.classId)
      if (
        objectRecord.isDoor !== 0 &&
        Number.isInteger(resolvedMode) &&
        resolvedMode >= 0 &&
        resolvedMode < objectRecord.lit.length
      ) {
        // Restore prevObjectMode before DoorSetMode 0x6fad5040 so 0->2=>1 and 2->0=>3 transitions fire cleanly.
        unit.mode = prevObjectMode
        doorSetModeRes = applyDoorSetMode0x6FAD5040(unit, objectRecord, resolvedMode, ev.eventFlag ?? 0, now)
      } else if (
        objectRecord.isDoor === 0 &&
        Number.isInteger(resolvedMode) &&
        resolvedMode >= 0 &&
        resolvedMode < objectRecord.lit.length
      ) {
        // D2Client.dll 0x6fad59f0: on mode change, #11090 (0x6fad5a1b) rolls #10595 once, then the tail
        // at 0x6fad5b05 rolls #10595 again; same-mode 0x0E rolls only in the tail (verified by object-light-113c.test.ts).
        if (prevObjectMode !== resolvedMode) {
          resetObjectAnim(unit, objectRecord)
        }
        // D2Client.dll 0x6fad59f0: update unit flags (0x02/0x20/0x100000), light, anim, shrine & sparkly-chest multigleam (0x47).
        const nextObjFlags0e = applyObjectUnitFlags0x6FAD5490(
          unit.classId,
          resolvedMode,
          unit.objectUnitFlags ?? (unit.flags & ~0xff),
          false,
        )
        unit.objectUnitFlags = nextObjFlags0e
        if (unit.interactType === undefined) {
          unit.flags = nextObjFlags0e
        }
        setObjectLight(unit, objectRecord, objectLitForMode(objectRecord, resolvedMode))
        resetObjectAnim(unit, objectRecord)
        // D2Client.dll 0x6fad5a24 (0x6fb1a220) / 0x6fad5950: clear shrine idle overlays on mode !== 0,
        // or re-attach them when returning to unactivated mode 0.
        syncShrineInit0x6FAD46F0(this, unit)
        const isSparkly0e =
          unit.classId === 354 ||
          unit.classId === 355 ||
          unit.classId === 356 ||
          unit.classId === 397 ||
          unit.classId === 405 ||
          unit.classId === 406 ||
          unit.classId === 407 ||
          unit.classId === 455
        if (isSparkly0e) {
          if (resolvedMode === 0) {
            if (!unit.overlays.some((o) => o.token === 'multigleam')) {
              this.attachUnitOverlay(unit, 'multigleam', true)
            }
          } else {
            removeUnitOverlay113c(unit, 'multigleam')
          }
        }
      }
    }
  }
  if (ev.source === 0x0d && unit.unitType === 'player') {
    const hasNonZeroAt = ev.at !== undefined && (ev.at.x !== 0 || ev.at.y !== 0)
    // D2Client.dll 0x6fac9830: only explicit coordinate cmds invoke 0x6fada1b0; non-coordinate cmds
    // (0x02/0x15/0x16/invalid) never touch unit position, and locomotion cmds fall back to NU/TN on (0,0)/miss.
    switch (ev.rawCmd) {
      case 0x06: // GH -> 0x6fac99fb (flag=1, threshold=10)
      case 0x12: // BL -> 0x6fac9b7b (flag=1, threshold=10)
      case 0x13: // non-FHR hit -> 0x6fac9ac2 (flag=1, threshold=10)
        if (hasNonZeroAt) {
          applyUnitDriftCheck0x6FADA1B0(this, unit, ev.at!.x, ev.at!.y, 1)
        }
        break
      case 0x19: // S1 -> 0x6fac9ce6 (flag=0)
        if (hasNonZeroAt) {
          applyUnitDriftCheck0x6FADA1B0(this, unit, ev.at!.x, ev.at!.y, 0)
        }
        break
      case 0x08: // DT: already ran flag=0 drift check before SetAnimMode(0)
      case 0x09: // DD (0x6fac9c1b): never touches position
        break
      case 0x14: // KB (0x6fac9ae2..0x6fac9b0d): snap to subtile center, pathType=11, distance 5
        if (hasNonZeroAt) {
          unit.x = Math.trunc(unit.x)
          unit.y = Math.trunc(unit.y)
          unit.pathType = PATHTYPE_KNOCKBACK_CLIENT
          const kbDx = ev.at!.x - unit.x
          const kbDy = ev.at!.y - unit.y
          const kbLen = Math.hypot(kbDx, kbDy)
          if (kbLen > 1e-4) {
            const kbScale = Math.min(5, kbLen) / kbLen
            unit.targetX = unit.x + kbDx * kbScale
            unit.targetY = unit.y + kbDy * kbScale
            unit.moveMode = 'knockback'
            unit.moving = true
          } else {
            unit.targetX = unit.x
            unit.targetY = unit.y
            unit.moveMode = 'knockback'
            unit.moving = false
          }
        }
        break
      case 0x00: {
        // WL/TW to target unit (0x6fac9963 -> 0x6fada070(type=msg[0], id=msg[1]); missing -> fallback 0x6fac98fa NU/TN)
        const inTown = isTownLevel(this.resolveAreaFromRevealedRooms(unit.x, unit.y) || this.areaId)
        const targetUnit =
          ev.at && ev.at.x <= 5 && ev.at.y !== 0 ? this.getUnit(unitTypeFromId(ev.at.x), ev.at.y) : undefined
        if (targetUnit && Math.hypot(targetUnit.x - unit.x, targetUnit.y - unit.y) > 1e-4) {
          unit.targetX = targetUnit.x
          unit.targetY = targetUnit.y
          unit.moveMode = 'walk'
          unit.moving = true
          unit.mode = inTown ? 6 : 2
        } else {
          unit.moving = false
          unit.moveMode = 'stop'
          unit.mode = inTown ? 5 : 1
        }
        break
      }
      case 0x01: {
        // WL/TW to location (0x6fac9939 -> 0x6fada040; zero coord or zero distance -> fallback 0x6fac98fa NU/TN)
        const inTown = isTownLevel(
          (hasNonZeroAt ? this.resolveAreaFromRevealedRooms(ev.at!.x, ev.at!.y) : 0) || this.areaId,
        )
        if (ev.at && ev.at.x !== 0 && ev.at.y !== 0 && Math.hypot(ev.at.x - unit.x, ev.at.y - unit.y) > 1e-4) {
          unit.targetX = ev.at.x
          unit.targetY = ev.at.y
          unit.moveMode = 'walk'
          unit.moving = true
          unit.mode = inTown ? 6 : 2
        } else {
          unit.moving = false
          unit.moveMode = 'stop'
          unit.mode = inTown ? 5 : 1
        }
        break
      }
      case 0x17: {
        // RN to loc (0x6fac9973 -> 0x6fada040; zero coord or zero distance -> fallback 0x6fac98fa NU/TN)
        const inTown = isTownLevel(
          (hasNonZeroAt ? this.resolveAreaFromRevealedRooms(ev.at!.x, ev.at!.y) : 0) || this.areaId,
        )
        if (ev.at && ev.at.x !== 0 && ev.at.y !== 0 && Math.hypot(ev.at.x - unit.x, ev.at.y - unit.y) > 1e-4) {
          unit.targetX = ev.at.x
          unit.targetY = ev.at.y
          unit.moveMode = 'run'
          unit.moving = true
        } else {
          unit.moving = false
          unit.moveMode = 'stop'
          unit.mode = inTown ? 5 : 1
        }
        break
      }
      case 0x18: {
        // RN to target unit (0x6fac99a2 -> 0x6fada070; fallback to NU/TN if absent)
        const inTown = isTownLevel(this.resolveAreaFromRevealedRooms(unit.x, unit.y) || this.areaId)
        const targetUnit =
          ev.at && ev.at.x <= 5 && ev.at.y !== 0 ? this.getUnit(unitTypeFromId(ev.at.x), ev.at.y) : undefined
        if (targetUnit && Math.hypot(targetUnit.x - unit.x, targetUnit.y - unit.y) > 1e-4) {
          unit.targetX = targetUnit.x
          unit.targetY = targetUnit.y
          unit.moveMode = 'run'
          unit.moving = true
        } else {
          unit.moving = false
          unit.moveMode = 'stop'
          unit.mode = inTown ? 5 : 1
        }
        break
      }
      case 0x07: // NU/TN -> 0x6fada460 (threshold 1)
        if (hasNonZeroAt) {
          unit.lastServerX = ev.at!.x & 0xffff
          unit.lastServerY = ev.at!.y & 0xffff
          const farFromStop =
            (unit.x === 0 && unit.y === 0) ||
            Math.abs(ev.at!.x - Math.trunc(unit.x)) > 1 ||
            Math.abs(ev.at!.y - Math.trunc(unit.y)) > 1
          if (farFromStop) {
            const isRemote = this.selfId !== 0 && unit.id !== this.selfId
            if (isRemote) {
              if (wasDead || (unit.x === 0 && unit.y === 0)) {
                // 0x6FADA460 bWasDead != 0 (revive): flag-2 zero-threshold snap.
                unit.x = ev.at!.x
                unit.y = ev.at!.y
                unit.targetX = ev.at!.x
                unit.targetY = ev.at!.y
              } else {
                // 0x6FADA460 living remote player > 1 sub-tile: RUN (0x17) catch-up.
                unit.targetX = ev.at!.x
                unit.targetY = ev.at!.y
                unit.moveMode = 'run'
                unit.moving = true
                unit.mode = 3
              }
            } else if (!wasDead && (unit.x !== 0 || unit.y !== 0)) {
              // 0x6FADA460 local player > 1 sub-tile: WALK (0x01) catch-up.
              unit.targetX = ev.at!.x
              unit.targetY = ev.at!.y
              unit.moveMode = 'walk'
              unit.moving = true
            }
          }
        }
        break
      case 0x02: // Interact target (unitType=at.x, unitId=at.y) — never snaps unit coords
      case 0x16: // Skill target unit (targetType=at.x, targetId=at.y)
        if (ev.at && ev.at.x <= 5 && ev.at.y !== 0) {
          unit.targetUnit = { unitType: unitTypeFromId(ev.at.x), id: ev.at.y }
        }
        break
      case 0x15: // Skill target XY
        if (hasNonZeroAt) {
          unit.targetX = ev.at!.x
          unit.targetY = ev.at!.y
        }
        break
      default:
        break
    }
  } else if (ev.at && (ev.at.x !== 0 || ev.at.y !== 0) && ev.source !== 0x0d) {
    unit.x = ev.at.x
    unit.y = ev.at.y
    if (!unit.moving) {
      unit.targetX = ev.at.x
      unit.targetY = ev.at.y
    }
  }
  if (ev.hitClass !== undefined) {
    unit.hitClass = ev.hitClass
  }
  if (ev.lifePct !== undefined) {
    if (unit.unitType === 'player') {
      // D2Client.dll 0x6fb5f5c4..0x6fb5f5da: ONLY S2C 0x0D updates party roster HP; S2C 0x0C (0x6fb5f5f0) never does.
      if (ev.source !== 0x0c) {
        const rosterEntry = this._party.get(unit.id)
        if (rosterEntry) {
          this._party.set(unit.id, { ...rosterEntry, lifePct: ev.lifePct })
        }
      }
      if (unit.mode === 0 || unit.mode === 17) {
        unit.lifePct = 0
      } else if (ev.lifePct > 0 && ev.source !== 0x0c) {
        unit.lifePct = ev.lifePct
      }
    } else if (ev.source !== 0x0c) {
      unit.lifePct = ev.lifePct
    }
  }
  if (unit.dead) {
    unit.lifePct = 0
    unit.moveMode = 'stop'
    unit.targetX = unit.x
    unit.targetY = unit.y
    unit.targetUnit = undefined
    unit.setDirection(unit.direction)
    this.clearUnitCastState(unit)
    const isSelfDeadUnit = unit.unitType === 'player' && this.selfId !== 0 && unit.id === this.selfId
    clearPredictedStates113c(unit, isSelfDeadUnit ? this._self : undefined)
    if (isSelfDeadUnit) this._predictedSelfAuraState = null
    unit.modeDurationMs = undefined
    unit.modeUntilMs = undefined
    unit.animStepSpeed256 = undefined
    unit.animEffRate = undefined
  }
  if (unit.unitType === 'object') {
    // D2Client.dll 0x6FAD514D: DoorSetMode clears collision immediately on target modes 2/4/5 (incl. 0->2 => mode 1),
    // while still stamping `_unblockedSubTiles` to clear static DT1 `COLLIDE_DOOR` bits on animated & non-animated doors.
    this.updateObjectCollisionFootprint(unit, doorSetModeRes?.clearCollision === true)
    if (
      ev.mode !== undefined &&
      unit.mode !== undefined &&
      Number.isInteger(unit.classId) &&
      unit.classId >= 0 &&
      unit.classId < OBJECTS_TXT_113C.length
    ) {
      const objectRecord = getObjectsTxtRecord113c(unit.classId)
      for (const snd of updateObjectModeSound113c(unit, objectRecord)) {
        this.pushSoundRequest({
          ...(snd.kind !== undefined ? { kind: snd.kind } : {}),
          ...(snd.soundId > 0 ? { soundId: snd.soundId } : {}),
          unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
          x: unit.x,
          y: unit.y,
          ...(snd.delayTicks !== undefined ? { delayTicks: snd.delayTicks } : {}),
        })
      }
    }
  }
  if (unit.unitType === 'player' && (effectiveNonMonMode !== undefined || ev.hitClass !== undefined || isPlayerNoFhrHit)) {
    const clsIdx =
      unit.classId >= 0 && unit.classId <= 6 ? unit.classId : (this._self.charClass ?? 0)
    const sndId = resolveSndUnitIdentity113c(unit)
    const morphMonRow = sndId.transformed ? resolveUnitMonSoundRow113c({ classId: sndId.classId }) : undefined
    const playerSounds = PLAYER_SOUND_TABLE_0x6FBA7694[clsIdx] ?? PLAYER_SOUND_TABLE_0x6FBA7694[0]!
    const isLocalPlayerSnd = this.selfId !== 0 && unit.id === this.selfId
    const playerUnitRef = { unitType: 'player' as const, id: unit.id, x: unit.x, y: unit.y }
    const effHitClass = ev.hitClass ?? 0
    const emitPlayerHitClassSounds = (effMode: number) => {
      if (unit.states.has(146)) return // STATE_INVIS (146) suppresses entire 0x6FAD3630
      if (effHitClass <= 0) return
      const ids = resolveHitClassSoundIds113c(effHitClass, { mode: effMode, unitType: 0 })
      for (let i = 0; i < ids.length; i++) {
        this.pushSoundRequest({
          soundId: ids[i]!,
          unit: playerUnitRef,
          x: unit.x,
          y: unit.y,
          ...(isLocalPlayerSnd && i === 0 ? { volume: 255 } : {}),
        })
      }
    }
    if (!wasDead && (effectiveNonMonMode === 0 || effectiveNonMonMode === 17)) {
      if (!unit.states.has(146)) {
        emitPlayerHitClassSounds(0)
        this.emitUnitDeathSound({
          unitType: 'player',
          unitId: unit.id,
          classId: clsIdx,
          x: unit.x,
          y: unit.y,
        })
      }
    } else if (
      !unit.dead &&
      (effectiveNonMonMode === 4 ||
        effectiveNonMonMode === 19 ||
        isPlayerNoFhrHit ||
        (effectiveNonMonMode === undefined && ev.hitClass !== undefined))
    ) {
      // D2Client.dll 0x6FAD3630: STATE_INVIS (146) suppresses entire function; STATE_FREEZE (1) / 0xA0 suppresses vocal;
      // player GH/KB vocal uses delayTicks = 2, and shapeshifted players play their transformed MonSounds hitSound.
      if (!unit.states.has(146)) {
        emitPlayerHitClassSounds(effectiveNonMonMode ?? unit.mode)
        // D2Client.dll 0x6FAD371F -> 0x6FB37BD0: suppress GH/KB vocal while active speech is playing.
        if (!unit.states.has(1) && (effHitClass & 0xf0) !== 0xa0 && !this.isSpeechPlaying()) {
          const hitVocalId = morphMonRow && morphMonRow.hitSound > 0 ? morphMonRow.hitSound : playerSounds.getHit1
          const hitDelay = morphMonRow ? (morphMonRow.hitDelay > 0 ? morphMonRow.hitDelay : undefined) : 2
          unit.lastModeSoundTick = this.frameCount
          this.pushSoundRequest({
            soundId: hitVocalId,
            unit: playerUnitRef,
            x: unit.x,
            y: unit.y,
            ...(hitDelay !== undefined ? { delayTicks: hitDelay } : {}),
          })
        }
      }
    } else if (!unit.dead && !blockSuppressed && effectiveNonMonMode === 9) {
      // D2Client.dll 0x6fac9b5c (0x12 BL -> mode 9) -> 0x6fad2d60 -> 0x6fad21c0: block_weapon_1 (398) / block_arrow_1 (401)
      const blockSnd = resolveBlockSoundId113c(effHitClass || (unit.hitClass ?? 0))
      if (blockSnd > 0) {
        unit.lastModeSoundTick = this.frameCount
        this._lastCombatSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: blockSnd,
          unit: playerUnitRef,
          x: unit.x,
          y: unit.y,
        })
      }
    } else if (!unit.dead && (ev.mode === 2 || ev.mode === 3 || ev.mode === 6)) {
      const isLocal = isLocalPlayerSnd
      const speed256 = Math.max(1, unit.animStepSpeed256 ?? 256)
      const stepTicks = Math.max(1, Math.floor((((unit.totalFrames || 8) << 8) / 2) / speed256))
      const debounceTicks = computeFootstepDebounceTicks113c(stepTicks)
      const lastFsTick = unit.lastFootstepTick ?? unit._lastFootstepTick ?? -100
      const elapsedTicks = Math.max(0, this.frameCount - lastFsTick)
      if (elapsedTicks >= debounceTicks || lastFsTick < 0) {
        unit.lastFootstepTick = this.frameCount
        unit._lastFootstepTick = this.frameCount
        const tileMat = this.queryTileFootstepMaterial(unit.x, unit.y)
        const fsSoundId =
          morphMonRow && morphMonRow.footstep > 0
            ? resolveFootstepSoundId113c(morphMonRow.footstep, this.areaId, ev.mode === 3, tileMat)
            : resolvePlayerFootstepSoundId113c(clsIdx, ev.mode, this.areaId, tileMat)
        const fsVol = computeFootstepVolume113c(isLocal, elapsedTicks, stepTicks)
        if (fsSoundId > 0) {
          this.pushSoundRequest({
            soundId: fsSoundId,
            unit: playerUnitRef,
            x: unit.x,
            y: unit.y,
            volume: fsVol,
          })
        }
      }
    } else if (
      !unit.dead &&
      !unit.castState &&
      (ev.mode === 7 || ev.mode === 8 || ev.mode === 11 || ev.mode === 12)
    ) {
      this.emitSkillKeyframeSound({
        skillId: unit.mode === 12 ? 1 : unit.mode === 11 ? 2 : 0,
        flag: 1,
        unitId: unit.id,
        unitType: unit.unitType,
        x: unit.x,
        y: unit.y,
        local: isLocalPlayerSnd,
      })
    }
  }
  if (unit.unitType === 'player' && this.selfId !== 0 && unit.id === this.selfId) {
    if (effectiveNonMonMode === 0 || effectiveNonMonMode === 17) {
      this._isSelfDead = true
      this._self.isDead = true
    } else if (effectiveNonMonMode !== undefined) {
      // D2Client.dll 0x6fac9830 (PLAYER_SetMode, e.g. 0x6fac9c39 rawCode=0x07 Neutral -> sub_6FB56210):
      // Transitioning to a non-death player mode clears UNITFLAG_DEAD.
      this._isSelfDead = false
      this._self.isDead = false
    }
    this._self.mode = unit.mode
    this._self.moving = unit.mode === 2 || unit.mode === 3 || unit.mode === 6
  }
}
