/**
 * ServerEvent state-machine dispatcher and public event-applier barrel (`src/client/world/events/index.ts`).
 */

import { unitTypeFromId, type ServerEvent } from '../../../netproto/index.ts'
import { resolveMonsterUModIds } from '../../../common/units/monster-death-fx.ts'
import { clearClientMonsterDeadModeOverlays113c } from '../monster-overlays-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { handleChat, handlePlaySound } from './chat-sound-events.ts'
import {
  handleCreateMissile,
  handleInteract,
  handleProtocolSync,
  handleSkillCast,
  handleUnitSkillEvent,
} from './combat-events.ts'
import {
  handleCursorClear,
  handleCursorItemAssign,
  handleItemFlagUpdate,
  handleItemRelate,
  handleUseSpecialItem,
} from './item-events.ts'
import { handleItemWorldAction } from './item-world-action.ts'
import { handleMerc } from './merc-events.ts'
import {
  handleCorpseAssign,
  handleNpc,
  handleNpcTransaction,
  handleQuestState,
  handleWaypointMenu,
} from './npc-quest-events.ts'
import { handleParty } from './party-events.ts'
import {
  handleCanGoToAct,
  handleCompressionInfo,
  handleEnvironmentSync,
  handleGameFlags,
  handleGameLogonAck,
  handleGameLogonSuccess,
  handleGameLogout,
  handleLoadAct,
  handleLoadComplete,
  handleOpenUi,
  handlePong,
  handlePortal,
  handleRoomHide,
  handleRoomReveal,
  handleSaveChunk,
  handleUnloadComplete,
} from './session-act-events.ts'
import { handleActiveSkill, handleSkillList } from './skill-events.ts'
import {
  handleExperience,
  handleLifeMana,
  handleStatSet,
  handleWalkVerify,
  handleWeaponSwitch,
} from './stat-events.ts'
import { handleStateEnd, handleStateSet, handleStateSkillEffect } from './state-events.ts'
import { handleTrade } from './trade-events.ts'
import { handleUnitAssign } from './unit-assign-event.ts'
import {
  handleMonsterSpecial,
  handleUnitHoverTextClear,
  handleUnitMode,
  handleUnitOverlay,
  handleUnitReassign,
  handleUnitRemove,
} from './unit-events.ts'
import { handleUnitMove } from './unit-move-event.ts'

export { executeCharsiImbueImpl } from './npc-quest-events.ts'
export { noteOutgoingCommandImpl } from './outgoing-commands.ts'
export { isPetHostileToLocal0x6FAD1B10 } from './party-events.ts'
export { extractD2sCharacterFlagsWord0x6FB5C530 } from './session-act-events.ts'
export { recalcUnitEquipment0x6FB32FE0 } from './shared-item-helpers.ts'
export { clearRevivedCorpseMarks113c } from './shared-unit-helpers.ts'
export { applyUnitModeImmediateImpl } from './unit-mode-immediate.ts'

export function applyWorldEventImpl(this: ClientWorldInternal, rawEv: ServerEvent | Record<string, unknown>, nowMs?: number): void {
  if (!rawEv || typeof rawEv !== 'object') return
  if (nowMs !== undefined && Number.isFinite(nowMs)) {
    this._clockMs = nowMs
    this._clockExplicit = true
    this._timeMs = nowMs
  }
  let ev: any = rawEv
  switch (ev.type) {
    case 'GameLoading':
      // S2C 0x00 (D2Client.dll 0x6fb5c520): shared bare `ret` no-op; does NOT mutate loading flags.
      break
    case 'GameLogonSuccess':
      handleGameLogonSuccess(this)
      break
    case 'CompressionInfo':
      handleCompressionInfo(this, ev)
      break
    case 'GameLogonAck':
      handleGameLogonAck(this, ev)
      break
    case 'GameFlags':
      handleGameFlags(this, ev)
      break
    case 'LoadAct':
      handleLoadAct(this, ev)
      break
    case 'LoadComplete':
      handleLoadComplete(this)
      break
    case 'EnvironmentSync':
      handleEnvironmentSync(this, ev)
      break
    case 'UnloadComplete':
      handleUnloadComplete(this, nowMs)
      break
    case 'GameLogout':
      handleGameLogout(this, ev)
      break
    case 'CanGoToAct':
      handleCanGoToAct(this)
      break
    case 'OpenUi':
      handleOpenUi(this, ev)
      break
    case 'RoomReveal':
      handleRoomReveal(this, ev)
      break
    case 'RoomHide':
      handleRoomHide(this, ev)
      break
    case 'UnitAssign':
      handleUnitAssign(this, ev, nowMs)
      break
    case 'UnitRemove':
      handleUnitRemove(this, ev)
      break
    case 'UnitMove': {
      const evAny = ev
      if (
        evAny.unitType === undefined ||
        evAny.unitType === null ||
        typeof evAny.id !== 'number' ||
        typeof evAny.mode !== 'string' ||
        evAny.to === undefined ||
        evAny.to === null ||
        evAny.currentX !== undefined
      ) {
        const rawUnitType = evAny.unitType ?? evAny.unit?.unitType
        const uType = typeof rawUnitType === 'number' ? unitTypeFromId(rawUnitType) : (rawUnitType ?? 'player')
        const uId = Number(evAny.id ?? evAny.unitId ?? evAny.unit?.id ?? 0)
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
          type: 'UnitMove',
          unitType: uType,
          id: uId,
          mode: evAny.mode ?? evAny.moveMode ?? 'walk',
          ...(evAny.source !== undefined ? { source: evAny.source } : {}),
          ...(evAny.moveType !== undefined ? { moveType: Number(evAny.moveType) } : {}),
          ...(evAny.hitClass !== undefined ? { hitClass: Number(evAny.hitClass) } : {}),
          ...(evAny.rawTargetType !== undefined ? { rawTargetType: Number(evAny.rawTargetType) } : {}),
          ...(evAny.rawTargetId !== undefined ? { rawTargetId: Number(evAny.rawTargetId) } : {}),
          ...(from ? { from } : {}),
          to: {
            x: toX,
            y: toY,
          },
          ...(evAny.target ? { target: evAny.target } : {}),
          ...(evAny.velocityPercent !== undefined ? { velocityPercent: Number(evAny.velocityPercent) } : {}),
          ...(evAny.pathType !== undefined ? { pathType: Number(evAny.pathType) } : {}),
          ...(evAny.npc !== undefined ? { npc: evAny.npc } : {}),
          ...(evAny.deferToUnitQueue113c === true ? { deferToUnitQueue113c: true } : {}),
        }
      }
      handleUnitMove(this, ev, nowMs)
      break
    }
    case 'UnitReassign':
      handleUnitReassign(this, ev, nowMs)
      break
    case 'UnitOverlay':
      handleUnitOverlay(this, ev)
      break
    case 'UnitHoverTextClear':
    case 'UnitOverhead':
      handleUnitHoverTextClear(this, ev)
      break
    case 'UnitMode':
      handleUnitMode(this, ev, nowMs)
      break
    case 'Interact':
      handleInteract(this, ev)
      break
    case 'SkillCast':
      handleSkillCast(this, ev, nowMs)
      break
    case 'ProtocolSync':
      handleProtocolSync(this, ev)
      break
    case 'MonsterSpecial':
      handleMonsterSpecial(this, ev)
      break
    case 'UnloadAct':
      break
    case 'CreateMissile':
      handleCreateMissile(this, ev)
      break
    case 'UnitSkillEvent':
      handleUnitSkillEvent(this, ev)
      break
    case 'StatSet':
      handleStatSet(this, ev)
      break
    case 'WalkVerify':
      handleWalkVerify(this, ev)
      break
    case 'LifeMana':
      handleLifeMana(this, ev)
      break
    case 'Experience':
      handleExperience(this, ev)
      break
    case 'StateSkillEffect':
      handleStateSkillEffect(this, ev)
      break
    case 'StateSet':
      handleStateSet(this, ev)
      break
    case 'StateEnd':
      handleStateEnd(this, ev)
      break
    case 'WeaponSwitch':
      handleWeaponSwitch(this)
      break
    case 'Item':
    case 'ItemEvent':
    case 'ItemAction':
    case 'WorldItemAction':
      handleItemWorldAction(this, ev, nowMs)
      break
    case 'CursorClear':
      handleCursorClear(this, ev, nowMs)
      break
    case 'UseSpecialItem':
      handleUseSpecialItem(this, ev)
      break
    case 'CursorItemAssign':
      handleCursorItemAssign(this, ev)
      break
    case 'ItemFlagUpdate':
      handleItemFlagUpdate(this, ev)
      break
    case 'ItemRelate':
      handleItemRelate(this, ev)
      break
    case 'SkillList':
      handleSkillList(this, ev)
      break
    case 'ActiveSkill':
      handleActiveSkill(this, ev)
      break
    case 'NpcMenu':
    case 'NpcInfo':
    case 'Npc':
      handleNpc(this, ev)
      break
    case 'NpcTransaction':
      handleNpcTransaction(this, ev)
      break
    case 'WaypointMenu':
      handleWaypointMenu(this, ev)
      break
    case 'QuestState':
      handleQuestState(this, ev)
      break
    case 'CorpseAssign':
      handleCorpseAssign(this, ev)
      break
    case 'Party':
      handleParty(this, ev)
      break
    case 'Trade':
      handleTrade(this, ev)
      break
    case 'Chat':
      handleChat(this, ev, nowMs)
      break
    case 'PlaySound':
      handlePlaySound(this, ev)
      break
    case 'Merc':
      handleMerc(this, ev)
      break
    case 'Portal':
      handlePortal(this, ev)
      break
    case 'Pong':
      handlePong(this, ev)
      break
    case 'SaveChunk':
      handleSaveChunk(this, ev)
      break
    case 'Warden':
    case 'Opaque':
      break
    case 'ActDataLoaded': {
      const area = ev.townAreaId ?? ev.areaId
      if (area === undefined || area === null) {
        throw new Error('ActDataLoaded missing areaId')
      }
      ev = {
        type: 'LoadAct',
        act: Number(ev.act ?? 0),
        mapSeed: Number(ev.mapSeed ?? 0) >>> 0,
        areaId: Number(area),
        objectSeed: Number(ev.unknown ?? 0) >>> 0,
      }
      handleLoadAct(this, ev)
      break
    }
    case 'PlayerAssign':
    case 'AssignPlayer':
    case 'EntitySpawn':
    case 'MonsterSpawned': {
      const rawId = ev.unitId ?? ev.id
      if (rawId === undefined || rawId === null) {
        throw new Error(`${ev.type} missing unitId`)
      }
      const isPlayerEv = ev.type === 'PlayerAssign' || ev.type === 'AssignPlayer'
      const uType =
        isPlayerEv
          ? 'player'
          : ev.type === 'MonsterSpawned'
            ? 'monster'
            : unitTypeFromId(ev.unitType ?? 1)
      const uId = Number(rawId)
      const lifePct = ev.hpRatio !== undefined
        ? Math.round(Number(ev.hpRatio))
        : ev.maxHp
          ? Math.round((Number(ev.hp ?? ev.maxHp) / Number(ev.maxHp)) * 128)
          : 128
      const defaultMode =
        uType === 'monster'
          ? lifePct <= 0
            ? 12
            : 1
          : uType === 'player'
            ? 1
            : 0
      const rawSpawnClassId = ev.classId !== undefined ? Number(ev.classId) : -1
      ev = {
        type: 'UnitAssign',
        classId: rawSpawnClassId >= 0 ? rawSpawnClassId : 0,
        isSelf:
          uType === 'player' &&
          (this.selfId !== 0 ? this.selfId === uId : (isPlayerEv || ev.isSelf === true)),
        unit: {
          unitType: uType,
          id: uId,
          classId: rawSpawnClassId,
          name: ev.name ?? ev.code,
          x: Number(ev.x ?? 0),
          y: Number(ev.y ?? 0),
          ...(ev.direction !== undefined ? { direction: Number(ev.direction) } : {}),
          lifePct,
          mode: ev.mode !== undefined ? Number(ev.mode) : defaultMode,
          ...(ev.monUMods !== undefined
            ? { monUMods: ev.monUMods }
            : Array.isArray(ev.modifiers)
              ? { monUMods: resolveMonsterUModIds(ev.modifiers) }
              : {}),
          ...(ev.isMinion !== undefined
            ? { isMinion: Boolean(ev.isMinion) }
            : ev.rank === 'minion'
              ? { isMinion: true }
              : {}),
          ...(ev.tempSummonExpireTick !== undefined
            ? { tempSummonExpireTick: Number(ev.tempSummonExpireTick) }
            : {}),
        },
      }
      handleUnitAssign(this, ev, nowMs)
      break
    }
    case 'ReassignPlayer':
      ev = {
        type: 'UnitReassign',
        unitType: unitTypeFromId(ev.unitType ?? 0),
        id: Number(ev.unitId ?? ev.id ?? 0),
        at: ev.at ?? { x: Number(ev.x ?? 0), y: Number(ev.y ?? 0) },
        snap: Boolean(ev.snap ?? ev.true ?? false),
      }
      handleUnitReassign(this, ev, nowMs)
      break
    case 'EntityRemove':
      ev = {
        type: 'UnitRemove',
        unitType: unitTypeFromId(ev.unitType ?? 1),
        id: Number(ev.unitId ?? ev.id ?? 0),
      }
      handleUnitRemove(this, ev)
      break
    case 'CastAtCoord':
      ev = {
        type: 'SkillCast',
        caster: ev.caster ?? ev.unit ?? { unitType: ev.unitType ?? 0, id: Number(ev.unitId ?? ev.id ?? (this.selfId || 1)) },
        skill: Number(ev.skill ?? ev.skillId ?? 0),
        level: Number(ev.level ?? 1),
        target: ev.at ?? ev.target ?? {
          x: Number(ev.targetX ?? ev.x ?? 0),
          y: Number(ev.targetY ?? ev.y ?? 0),
        },
      }
      handleSkillCast(this, ev, nowMs)
      break
    case 'CastOnUnit':
      ev = {
        type: 'SkillCast',
        caster: ev.caster ?? ev.unit ?? { unitType: ev.unitType ?? 0, id: Number(ev.unitId ?? ev.id ?? (this.selfId || 1)) },
        skill: Number(ev.skill ?? ev.skillId ?? 0),
        level: Number(ev.level ?? 1),
        target: ev.target ?? {
          unitType: ev.targetType ?? ev.targetUnitType ?? 1,
          id: Number(ev.targetId ?? ev.targetUnitId ?? 0),
        },
      }
      handleSkillCast(this, ev, nowMs)
      break
    case 'ChatMessage':
      ev = {
        type: 'Chat',
        kind: 'say',
        from: ev.speaker ?? ev.from ?? 'Server',
        text: String(ev.text ?? ''),
      }
      handleChat(this, ev, nowMs)
      break
    case 'LifeManaPotUpdate':
    case 'PlayerLifeManaChange':
      ev = {
        type: 'LifeMana',
        life: Number(ev.life ?? 0),
        mana: Number(ev.mana ?? 0),
        stamina: Number(ev.stamina ?? 0),
        ...(ev.lifeRegen !== undefined ? { lifeRegen: Number(ev.lifeRegen) } : {}),
        ...(ev.manaRegen !== undefined ? { manaRegen: Number(ev.manaRegen) } : {}),
        at: ev.at ?? { x: Number(ev.x ?? 0), y: Number(ev.y ?? 0) },
      }
      handleLifeMana(this, ev)
      break
    case 'StatChange':
    case 'UnitStatUpdate':
      ev = {
        type: 'StatSet',
        ...(ev.source !== undefined ? { source: ev.source } : {}),
        ...(ev.unit
          ? { unit: ev.unit }
          : ev.unitType !== undefined && ev.unitId !== undefined
            ? { unit: { unitType: unitTypeFromId(ev.unitType), id: Number(ev.unitId) } }
            : {}),
        stat: Number(ev.stat ?? ev.statId ?? 0),
        value: Number(ev.value ?? 0),
        param: Number(ev.param ?? 0),
        ...(ev.flag !== undefined ? { flag: Number(ev.flag) } : {}),
      }
      handleStatSet(this, ev)
      break
    case 'UnitState': {
      const uRef = ev.unit ?? {
        unitType: unitTypeFromId(ev.unitType ?? 0),
        id: Number(ev.unitId ?? (this.selfId || 1)),
      }
      if (ev.active === false) {
        ev = {
          type: 'StateEnd',
          unit: uRef,
          state: Number(ev.stateId ?? ev.state ?? 0),
        }
        handleStateEnd(this, ev)
      } else {
        ev = {
          type: 'StateSet',
          unit: uRef,
          state: Number(ev.stateId ?? ev.state ?? 0),
          ...(Array.isArray(ev.stats) ? { stats: ev.stats } : {}),
        }
        handleStateSet(this, ev)
      }
      break
    }
    case 'SkillUpdate': {
      const baseLevel = Number(ev.baseLevel ?? ev.level ?? 0)
      const bonus = Number(ev.bonusLevel ?? ev.bonus ?? 0)
      ev = {
        type: 'SkillList',
        unitId: Number(ev.unitId ?? this.selfId),
        skills: [
          {
            skillId: Number(ev.skillId ?? ev.skill ?? 0),
            skill: Number(ev.skillId ?? ev.skill ?? 0),
            level: baseLevel + bonus,
            baseLevel,
            bonus,
          },
        ],
      }
      handleSkillList(this, ev)
      break
    }
    case 'MercStatChange':
      ev = {
        type: 'Merc',
        kind: 'stat',
        mercId: Number(ev.mercId ?? 0),
        stat: Number(ev.statId ?? ev.stat ?? 0),
        value: Number(ev.value ?? 0),
      }
      handleMerc(this, ev)
      break
    case 'Damage': {
      const isPlayerTarget = unitTypeFromId(ev.unitType ?? 1) === 'player'
      ev = {
        type: 'UnitMode',
        unitType: ev.unitType ?? 1,
        id: Number(ev.unitId ?? ev.id ?? 0),
        mode: Number(ev.mode ?? (ev.lifePct === 0 ? (isPlayerTarget ? 17 : 12) : (isPlayerTarget ? 4 : 3))),
        lifePct: Number(ev.lifePct ?? 0),
      }
      handleUnitMode(this, ev, nowMs)
      break
    }
    case 'UnitUseSkillOnTarget':
    case 'UnitUseSkill':
      this.emitSkillCastSound({
        skillId: Number(ev.skill ?? ev.skillId ?? 0),
        charclass: ev.charclass,
        x: ev.x !== undefined ? Number(ev.x) : undefined,
        y: ev.y !== undefined ? Number(ev.y) : undefined,
        unitId: ev.unitId !== undefined ? Number(ev.unitId) : undefined,
      })
      return
    case 'MissileImpact':
      this.emitMissileImpactSound({
        missileId: ev.missileId,
        entityId: ev.entityId !== undefined ? Number(ev.entityId) : undefined,
        x: ev.x !== undefined ? Number(ev.x) : undefined,
        y: ev.y !== undefined ? Number(ev.y) : undefined,
        prog: ev.prog,
      })
      return
    case 'AssignNpc': {
      const uId = Number(ev.unitId ?? ev.id ?? 0)
      if (uId > 0) {
        this._deadSoundUnitIds.delete(uId)
      }
      const rawNpcClassId = ev.classId !== undefined ? Number(ev.classId) : -1
      ev = {
        type: 'UnitAssign',
        classId: rawNpcClassId >= 0 ? rawNpcClassId : 0,
        isSelf: false,
        unit: {
          unitType: 'monster',
          id: uId,
          classId: rawNpcClassId,
          x: Number(ev.x ?? 0),
          y: Number(ev.y ?? 0),
          lifePct: ev.life !== undefined && Number(ev.life) <= 0 ? 0 : 128,
          mode: ev.life !== undefined && Number(ev.life) <= 0 ? 12 : 1,
        },
      }
      handleUnitAssign(this, ev, nowMs)
      break
    }
    case 'NpcState': {
      const uId = Number(ev.unitId ?? ev.id ?? 0)
      const state = Number(ev.state ?? ev.mode ?? 0)
      const existing = uId > 0 ? this.getUnit('monster', uId) : undefined
      if (state === 0x08 || state === 0x09) {
        this.emitUnitDeathSound({
          unitType: 1,
          unitId: uId,
          classId: existing?.classId ?? (ev.classId !== undefined ? Number(ev.classId) : -1),
          x: ev.x !== undefined ? Number(ev.x) : existing?.x,
          y: ev.y !== undefined ? Number(ev.y) : existing?.y,
        })
      }
      if (existing) {
        const wasDead = existing.dead
        existing.mode = state === 0x08 || state === 0x09 ? 12 : state
        if (ev.x !== undefined) existing.x = Number(ev.x)
        if (ev.y !== undefined) existing.y = Number(ev.y)
        if (state === 0x08 || state === 0x09 || (ev.life !== undefined && Number(ev.life) <= 0)) {
          existing.lifePct = 0
        }
        if (!wasDead && existing.dead) {
          existing.diedAtMs = this._timeMs
        }
        if (existing.mode === 12) {
          clearClientMonsterDeadModeOverlays113c(existing)
        }
      }
      return
    }
  }

  if (this._changeListeners.size > 0) {
    for (const cb of this._changeListeners) {
      cb(ev)
    }
  }
}
