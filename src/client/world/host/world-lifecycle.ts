/**
 * Reset, queue drains, unit lifecycle, and sound/overlay/missile/skill host helpers for `ClientWorld`.
 */

import { SKILLS_BY_ID } from '../../../common/data/skills-catalog.ts'
import { LIGHT_SEED_HI } from '../../../common/drlg/light-grid.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { shouldFreezeMonsterSequenceAtEnd113c } from '../../../common/units/monai-113c.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { type ClientCommand, type ServerEvent, type UnitType, unitTypeFromId } from '../../../netproto/index.ts'
import type { WorldSoundRequest } from '../../audio/d2gs-play-sound-113c.ts'
import { NEHLITHAK_CONTROL_MISSILE, NIHLATHAK_MONSTER_CLASS, NIHLITHAK1_MISSILE } from '../boss-death-cltdo-113c.ts'
import { ClientUnit, makeUnitKey, type QueuedUnitPacket113c } from '../client-unit.ts'
import { isWorldstoneShakeLevel, WORLDSTONE_SHAKE_MISSILE } from '../quest-fx-worldstone-113c.ts'
import { runItemCltEffect113c, runSkillDoTargetTail113c } from '../skill-prg-dispatch-113c.ts'
import { removeUnitStateAndStats113c } from '../state-ids-113c.ts'
import { applyUnitModeImmediateImpl, noteOutgoingCommandImpl } from '../world-event-applier.ts'
import { triggerMissileImpactImpl } from '../world-missile-stepper.ts'
import { dispatchMonUniqueEvent113c, spawnDenOfEvilLightsInRoomImpl } from '../world-quest-fx.ts'
import {
  applySkillCastToUnitImpl,
  resolveCastActionFrameDelayMsImpl,
  spawnMartialArtsReleaseTierImpl,
  spawnMissileByKeyImpl,
  spawnMissilesForSkillImpl,
  spawnMonsterModeMissileImpl,
} from '../world-skill-missiles.ts'
import { DEAD_MERC_NAME_ID_NONE, isMonsterOneShotMode, type SpawnMissileOptions } from '../world-skill-state-tables.ts'
import type { ClientWorldHostContext } from './world-host-context.ts'

/** Queue a MonStats classId for background art preloading (`D2Client.dll 0x6FB1A0C0`, drained by `main.ts`). */
export function requestMonsterPreload(ctx: ClientWorldHostContext, classId: number): void {
  const cls = Math.trunc(classId)
  if (!Number.isFinite(cls) || cls < 0) return
  if (!ctx._monsterPreloadRequests.includes(cls)) {
    ctx._monsterPreloadRequests.push(cls)
  }
}

export function drainWorldSoundRequests(ctx: ClientWorldHostContext): WorldSoundRequest[] {
  // Stop the travel sound of every missile that left the world through a path without its own
  // missile-destroy (collision, server removal, area cleanup...); a looping travel sound would never end (#991).
  for (const entityId of ctx._soundMissileIds) {
    if (!ctx._units.has(makeUnitKey('missile', entityId))) {
      ctx._soundMissileIds.delete(entityId)
      ctx._soundRequests.push({ kind: 'missile-destroy', entityId })
    }
  }
  // 0x6fb56d61 -> 0x6fad3120 -> 0x6fb38c20: stop the mode-bound loop sound of every object that left the world (#998).
  for (const objectId of ctx._soundLoopObjectIds) {
    if (!ctx._units.has(makeUnitKey('object', objectId))) {
      ctx._soundLoopObjectIds.delete(objectId)
      ctx._soundRequests.push({
        kind: 'unit-loop-stop',
        unit: { unitType: 'object', id: objectId },
      })
    }
  }
  if (ctx._soundRequests.length === 0) return []
  return ctx._soundRequests.splice(0, ctx._soundRequests.length)
}

export function clearUnitCastState(ctx: ClientWorldHostContext, unit: ClientUnit): void {
  const prevCastMode = unit.castState?.mode
  const prevCastSkillId = unit.castState?.skillId
  const prevCastStartedAtMs = unit.castState?.startedAtMs
  const freezeMonsterSequence =
    unit.unitType === 'monster' &&
    unit.mode === 14 &&
    shouldFreezeMonsterSequenceAtEnd113c(unit.classId, prevCastSkillId ?? unit.lastSkillId)
  unit.castState = undefined
  unit.altitude = 0
  unit.modeUntilMs = undefined
  unit.modeDurationMs = undefined
  unit.modeElapsedMs = undefined
  if (!freezeMonsterSequence) {
    unit.activeSeqMode = undefined
    unit.animStepSpeed256 = undefined
  } else if (unit.animStartedAtMs === undefined && prevCastStartedAtMs !== undefined) {
    unit.animStartedAtMs = prevCastStartedAtMs
  }
  unit.animEffRate = undefined
  if (
    prevCastSkillId === 107 ||
    prevCastSkillId === 132 ||
    prevCastSkillId === 143 ||
    prevCastSkillId === 151
  ) {
    const isSelfUnit = unit.unitType === 'player' && (unit.id === ctx.selfId || ctx.selfId === 0)
    const selfMirror = isSelfUnit ? ctx._self : undefined
    removeUnitStateAndStats113c(unit, 18, selfMirror)
    if (prevCastSkillId === 151) {
      removeUnitStateAndStats113c(unit, 174, selfMirror)
      ctx.pushSoundRequest({
        kind: 'unit-sound-stop',
        soundId: 2531,
        skillId: 151,
        unitId: unit.id,
        unit: {
          unitType: unit.unitType,
          id: unit.id,
          x: unit.x,
          y: unit.y,
          ...(isSelfUnit ? { isLocalPlayer: true } : {}),
        },
        x: unit.x,
        y: unit.y,
        local: isSelfUnit,
      })
    }
  }
  if (
    !unit.dead &&
    !freezeMonsterSequence &&
    (unit.mode === prevCastMode ||
      (unit.unitType === 'player' &&
        (unit.mode === 4 || (unit.mode >= 7 && unit.mode <= 16) || unit.mode === 18)) ||
      (unit.unitType === 'monster' &&
        (isMonsterOneShotMode(unit.mode) || unit.mode === 14)))
  ) {
    unit.mode = unit.unitType === 'player' && isTownLevel(ctx.areaId) ? 5 : 1
  }
  if (unit.unitType === 'player' && (unit.id === ctx.selfId || ctx.selfId === 0)) {
    ctx._self.castState = undefined
    ctx._self.mode = unit.mode
  }
}

export function spawnMissileByKey(ctx: ClientWorldHostContext, missileKey: string, startX: number, startY: number, targetX: number, targetY: number, opts?: SpawnMissileOptions): ClientUnit {
  const missile = spawnMissileByKeyImpl.call(
    ctx,
    missileKey,
    startX,
    startY,
    targetX,
    targetY,
    opts,
  )
  if (missile.aborted === true) {
    return missile
  }
  if (opts?.isMultishotCopy !== true && opts?.ownerType === 'monster' && opts.ownerId !== undefined) {
    const ownerMon = ctx._monsters.get(opts.ownerId)
    if (ownerMon) {
      // D2Client.dll 0x6FAD12F0 evIdx = 4 (e.g. umod 29 multishot fan 0x6FAD0180).
      dispatchMonUniqueEvent113c(ctx, ownerMon, 4, missile)
    }
  }
  return missile
}

/** One martial-arts release tier (`SkillCltDoFunc` slot of Skills.txt `cltprgfunc[tier - 1]`). */
export function spawnMartialArtsReleaseTier(ctx: ClientWorldHostContext, unit: ClientUnit, skillId: number, tier: number, targetX: number, targetY: number, target?: ClientUnit | null, skillLevel = 1): boolean {
  return spawnMartialArtsReleaseTierImpl.call(
    ctx,
    unit,
    skillId,
    tier,
    targetX,
    targetY,
    target,
    skillLevel,
  )
}

export function spawnDenOfEvilLightsInRoom(ctx: ClientWorldHostContext, roomSubX: number, roomSubY: number, roomSubW: number, roomSubH: number): ClientUnit[] {
  return spawnDenOfEvilLightsInRoomImpl.call(
    ctx,
    roomSubX,
    roomSubY,
    roomSubW,
    roomSubH,
  )
}

/**
 * `D2Client.dll` `0x6FACE070`: consumes `questLog.baalThroneMonsterPending` (set by `S2C 0x50` type 36),
 * spawns `2..4` client-only (`flags |= 0x200000`) `UNIT_MONSTER` units of `classId = 0x95` (`149`, chicken)
 * at `(x + (i & 1), y + (i & 1))`, and records `baalThroneLastMonsterGuid` / `baalThroneMonsterSpawned`.
 */
export function spawnPendingBaalThroneClientMonsters113c(ctx: ClientWorldHostContext, x: number = ctx._self.x, y: number = ctx._self.y): readonly ClientUnit[] {
  // D2Client.dll 0x6FAD5D30..0x6FAD5D43: only spawn if [0x6FBD339F]!=0 AND 0x6FACD6E0 returns 0.
  if (!ctx._questLog.baalThroneMonsterPending || ctx.hasLiveBaalThroneClientMonster113c()) {
    return []
  }
  const plan = ctx._questLog.consumeBaalThroneMonsterSpawn113c(ctx._questFxSeed, x, y)
  if (!plan) return []
  const spawned: ClientUnit[] = []
  let lastAllocatedUnitId = ctx._questLog.baalThroneLastMonsterWorldUnitId
  for (const s of plan.spawns) {
    // Allocate in disjoint high client-only namespace (`0x7f110000+`), never overwriting live server monsters (`0x6FB577BC`).
    let unitId = s.worldUnitId
    while (ctx._units.has(makeUnitKey('monster', unitId))) {
      unitId = (unitId + 1) >>> 0
    }
    const unit = new ClientUnit({
      unitType: 'monster',
      id: unitId,
      classId: plan.classId,
      x: s.x,
      y: s.y,
      mode: 1,
      flags: 0x200000,
    })
    ctx._units.set(unit.key, unit)
    lastAllocatedUnitId = unitId
    spawned.push(unit)
  }
  ctx._questLog.baalThroneLastMonsterWorldUnitId = lastAllocatedUnitId
  return spawned
}

/**
 * `D2Client.dll` `0x6FACD6E0`: returns true if `baalThroneMonsterSpawned` is set and the last
 * spawned client-only class `0x95` monster (`flags & 0x200000`) is present in the world.
 */
export function hasLiveBaalThroneClientMonster113c(ctx: ClientWorldHostContext): boolean {
  if (!ctx._questLog.baalThroneMonsterSpawned) return false
  const targetId =
    ctx._questLog.baalThroneLastMonsterWorldUnitId || ctx._questLog.baalThroneLastMonsterGuid
  const u = ctx.getUnit('monster', targetId)
  return u !== undefined && u.unitType === 'monster' && (u.flags & 0x200000) !== 0 && u.classId === 0x95
}

/**
 * 0x6fb02af0 (special quest event 17) once Nihlathak is found: 0x6fb5ff10 creates 0x25e `nehlithakcontrol` and then
 * 0x25b `nihlithak1` at his cell from the local player, and his unit+0xc8 gets 0x40000 (not drawn).
 */
export function startNihlathakShowAt(ctx: ClientWorldHostContext, mon: ClientUnit): void {
  if (mon.unitType !== 'monster' || mon.classId !== NIHLATHAK_MONSTER_CLASS) {
    throw new Error(`startNihlathakShowAt: unit ${mon.key} is not MonStats 526 nihlathakboss`)
  }
  const x = Math.floor(mon.x)
  const y = Math.floor(mon.y)
  const owner = { ownerType: 'player' as const, ownerId: ctx.selfId || 1 }
  const ctl = ctx.spawnMissileByKey('nehlithakcontrol', x, y, x, y, { classId: NEHLITHAK_CONTROL_MISSILE, ...owner })
  ctl.vx = 0
  ctl.vy = 0
  const body = ctx.spawnMissileByKey('nihlithak1', x, y, x, y, { classId: NIHLITHAK1_MISSILE, ...owner })
  body.vx = 0
  body.vy = 0
  mon.clientNoDraw = true
}

/**
 * 0x6fb032c0 for the local player's current level: levels 131 / 132 create the worldstone shake once per visit when
 * armed; any other level re-allows it.
 */
export function updateWorldstoneShakeTrigger(ctx: ClientWorldHostContext, levelId: number): ClientUnit | undefined {
  if (!isWorldstoneShakeLevel(levelId)) {
    if (ctx._worldstoneShakeSpawned) {
      ctx._worldstoneShakeSpawned = false
      for (const [k, u] of ctx._units.entries()) {
        if (u.unitType === 'missile' && u.classId === WORLDSTONE_SHAKE_MISSILE) {
          ctx._units.delete(k)
        }
      }
      ctx.clearScreenShake()
    }
    return undefined
  }
  if (ctx._worldstoneShakeSpawned || !ctx._worldstoneShakeArmed || ctx.selfId === 0) return undefined
  const self = ctx.getUnit('player', ctx.selfId)
  if (!self) return undefined
  ctx._worldstoneShakeSpawned = true
  const x = Math.floor(self.x)
  const y = Math.floor(self.y)
  const m = ctx.spawnMissileByKey('worldstone shake', x, y, x, y, {
    classId: WORLDSTONE_SHAKE_MISSILE,
    ownerType: 'player',
    ownerId: ctx.selfId,
  })
  m.vx = 0
  m.vy = 0
  m.cltCountdown = 0
  return m
}

export function resolveCastActionFrameDelayMs(ctx: ClientWorldHostContext, unit: ClientUnit, mode: number, skillId: number, _seqNum: number, stepSpeed256: number, durationMs: number): number {
  return resolveCastActionFrameDelayMsImpl.call(
    ctx,
    unit,
    mode,
    skillId,
    _seqNum,
    stepSpeed256,
    durationMs,
  )
}

export function spawnMonsterModeMissile(ctx: ClientWorldHostContext, unit: ClientUnit, mode?: number, targetX?: number, targetY?: number): ClientUnit | undefined {
  return spawnMonsterModeMissileImpl.call(
    ctx,
    unit,
    mode,
    targetX,
    targetY,
  )
}

export function spawnMissilesForSkill(ctx: ClientWorldHostContext, caster: ClientUnit, skillId: number, targetX: number, targetY: number, skillLevel = 1, isSecondHand = false, triggerParam?: number, emitDoSoundBeforeTail = false): boolean {
  // 1.13c client Do 0x6FB52C90: `param` (`[esp+0x34]`) from item casts or S2C 0x99/0x9A selects:
  // - 0x6FB52D02..0x6FB52DB8: when `cltmissile > 0` and `param != 0` and target coords are non-zero,
  //   spawns at `(targetX, targetY)` heading outward to `(2*targetX - caster.x, 2*targetY - caster.y)`.
  // - 0x6FB52DD8..0x6FB52DF4: when `param != 0` and `ItemCltEffect > 1`, runs `SkillCltDoFunc[ItemCltEffect]`
  //   instead of `cltdofunc`. When `0x99`/`0x9A` supplies an explicit wire `triggerParam` (including `0`),
  //   never consult `caster.castState?.itemOrigin` (which belongs to an unrelated ongoing cast).
  const row = getSkillClientRow113c(skillId)
  const hasExplicitNonZeroParam = triggerParam !== undefined && triggerParam !== 0
  const isItemEffectParam =
    triggerParam !== undefined
      ? triggerParam !== 0
      : (caster.castState as { itemOrigin?: boolean } | undefined)?.itemOrigin === true
  const itemCltEffect = isItemEffectParam ? (row?.itemCltEffect ?? 0) : 0
  let doOk = true
  if (hasExplicitNonZeroParam && row && row.cltMissile !== '' && row.cltDoFunc === 0 && targetX !== 0 && targetY !== 0) {
    const dx = targetX - caster.x
    const dy = targetY - caster.y
    const isSkillLob = skillId === 251 || skillId === 283 || skillId === 286
    ctx.spawnMissileByKey(row.cltMissile, targetX, targetY, targetX + dx, targetY + dy, {
      ownerType: caster.unitType,
      ownerId: caster.id,
      sourceSkillId: skillId,
      skillLevel,
      ...(isSkillLob ? { lob: true, lobClampRange: true, lobHeight: 0x1e } : {}),
    })
  } else if (itemCltEffect > 1) {
    doOk = runItemCltEffect113c(
      ctx,
      caster,
      skillId,
      itemCltEffect,
      skillLevel,
      () =>
        spawnMissilesForSkillImpl.call(
          ctx,
          caster,
          skillId,
          targetX,
          targetY,
          skillLevel,
          isSecondHand,
        ),
      targetX,
      targetY,
    )
  } else {
    doOk =
      spawnMissilesForSkillImpl.call(
        ctx,
        caster,
        skillId,
        targetX,
        targetY,
        skillLevel,
        isSecondHand,
      ) !== false
  }
  if (caster.castState?.skillId === skillId) {
    // 0x6FB52E34: free cast light once Skills ClientDo runs on the action frame.
    caster.castState.castLightFreed = true
  }
  if (doOk && !isSecondHand) {
    const isSelfCaster =
      caster.unitType === 'player' && (caster.id === ctx.selfId || ctx.selfId === 0)
    // 1.13c client Do tail (0x6FB52E5F -> 0x6FB52E7A -> 0x6FB52EA4):
    // `dosound` (+0x100) MUST fire BEFORE `tgtsound` / `tgtoverlay` (`runSkillDoTargetTail113c`),
    // strictly gated on `doOk !== false`.
    if (emitDoSoundBeforeTail && row && row.doSound > 0) {
      ctx.pushSoundRequest({
        soundId: row.doSound,
        skillId,
        unitId: caster.id,
        unit: {
          unitType: caster.unitType,
          id: caster.id,
          x: caster.x,
          y: caster.y,
          ...(isSelfCaster ? { isLocalPlayer: true } : {}),
        },
        x: caster.x,
        y: caster.y,
        local: isSelfCaster,
      })
    }
    // 1.13c client Do tail (0x6FB52E7A / 0x6FB52EA4): runs ONLY when SkillCltDoFunc returned non-zero.
    runSkillDoTargetTail113c(
      ctx,
      skillId,
      resolveSkillDoTargetUnit(ctx, caster, skillId, targetX, targetY),
    )
    // 1.13c D2Client.dll 0x6FB52EF1..0x6FB52F3D: update local player skill-delay timestamp ONLY when
    // gpPlayer == pUnit (`isSelf`), at Do time, clamped to <= 0x0C (12) frames (and only when seqFrame == 0 for SQ mode 18).
    const seqOk =
      caster.mode !== 18 || ((caster.castState?.dwFrame ?? 0) >> 8) === 0
    const rawDelayFrames = SKILLS_BY_ID[skillId]?.delay ?? 0
    if (isSelfCaster && seqOk && rawDelayFrames > 0) {
      const clampedFrames = Math.min(12, rawDelayFrames)
      const delayMs = clampedFrames * 40
      const now = ctx.resolveEventNowMs()
      ctx._skillDelayUntilMs = now + delayMs
      ctx._skillDelayDurationMs = delayMs
      caster.states.add(121)
      ctx._self.states.add(121)
    }
  }
  return doOk
}

/**
 * The caster's current target unit (`D2Client.dll 0x6FB55F70` -> `0x6FADA0B0` + `D2Common.#10392`):
 * validates `(unitType, id)` strictly in the unit table, clears stale `caster.targetUnit` on miss,
 * and returns `undefined` when absent/removed (never falling back across unit types or to proximity bystanders).
 */
function resolveSkillDoTargetUnit(ctx: ClientWorldHostContext, caster: ClientUnit, _skillId: number, _targetX: number, _targetY: number): ClientUnit | undefined {
  const ref = caster.targetUnit
  if (ref === undefined) return undefined
  const explicit = ctx.getUnit(ref.unitType as UnitType, ref.id)
  if (!explicit) {
    caster.targetUnit = undefined
    return undefined
  }
  if (explicit === caster || explicit.unitType === 'missile') return undefined
  return explicit
}

export function applySkillCastToUnit(ctx: ClientWorldHostContext, unit: ClientUnit, skillId: number, targetX: number, targetY: number, skillLevel = 1, spawnVisuals = true, nowMs?: number, itemOrigin = false): void {
  applySkillCastToUnitImpl.call(
    ctx,
    unit,
    skillId,
    targetX,
    targetY,
    skillLevel,
    spawnVisuals,
    nowMs,
    itemOrigin,
  )
}

export function noteOutgoingCommand(ctx: ClientWorldHostContext, cmd: ClientCommand, nowMs?: number, selfXOverride?: number, selfYOverride?: number): void {
  noteOutgoingCommandImpl.call(
    ctx,
    cmd,
    nowMs,
    selfXOverride,
    selfYOverride,
  )
}

export function triggerMissileImpact(ctx: ClientWorldHostContext, missile: ClientUnit, hitX: number, hitY: number, isWallHit: boolean, hitUnit?: ClientUnit): boolean {
  return triggerMissileImpactImpl.call(
    ctx,
    missile,
    hitX,
    hitY,
    isWallHit,
    hitUnit,
  )
}

export function getUnitsByType(ctx: ClientWorldHostContext, unitType: UnitType): ClientUnit[] {
  const typeName = unitTypeFromId(unitType)
  if (typeName === 'player') return ctx._units.playerUnits().slice()
  if (typeName === 'object') return ctx._units.objectUnits().slice()
  const out: ClientUnit[] = []
  for (const u of ctx._units.values()) {
    if (u.unitType === typeName) {
      out.push(u)
    }
  }
  return out
}

export function ensureUnit(ctx: ClientWorldHostContext, unitType: UnitType, id: number): ClientUnit {
  const key = makeUnitKey(unitType, id)
  let unit = ctx._units.get(key)
  const typeName = unitTypeFromId(unitType)
  const knownMonsterClassId = typeName === 'monster' ? ctx.resolveKnownMonsterClassId(id) : 0
  if (!unit) {
    const isOwnMercOrPet =
      typeName === 'monster' && (ctx.isOwnMercUnitId(id) || ctx.isOwnPetUnitId(id))
    const initX = isOwnMercOrPet && (ctx._self.x !== 0 || ctx._self.y !== 0) ? ctx._self.x : 0
    const initY = isOwnMercOrPet && (ctx._self.x !== 0 || ctx._self.y !== 0) ? ctx._self.y : 0
    unit = new ClientUnit({
      unitType: typeName,
      id,
      classId: knownMonsterClassId,
      x: initX,
      y: initY,
      ...(typeName === 'player' ? { mode: isTownLevel(ctx.areaId) ? 5 : 1 } : {}),
    })
    if (typeName === 'monster') {
      const pet = ctx._pets.get(id)
      if (pet) {
        unit.ownerType = 'player'
        unit.ownerId = pet.ownerId || ctx.selfId
      }
      const pendingMercStats = ctx._pendingMercStats.get(id)
      if (pendingMercStats) {
        for (const [statId, val] of pendingMercStats) {
          unit.stats.set(statId, val)
        }
      }
      if (ctx._merc && ctx._merc.mercId === id) {
        for (const [statId, val] of ctx._merc.stats) {
          unit.stats.set(statId, val)
        }
        if (ctx._merc.exp !== undefined && !unit.stats.has(13)) {
          unit.stats.set(13, ctx._merc.exp)
        }
      }
    }
    ctx._units.set(key, unit)
    if (typeName === 'monster' && isOwnMercOrPet && knownMonsterClassId > 0) {
      ctx._monsters.set(id, unit)
      if (!ctx.npcMotion.getUnit(id) && (initX !== 0 || initY !== 0)) {
        ctx.npcMotion.spawnMonster({
          unitId: id,
          classId: knownMonsterClassId,
          x: initX,
          y: initY,
          mode: unit.mode,
          direction: unit.direction,
          lifePct: unit.lifePct,
          isDead: unit.dead,
        })
      }
    }
  } else if (typeName === 'monster') {
    if (unit.classId === 0 && knownMonsterClassId > 0) {
      unit.classId = knownMonsterClassId
    }
    if (ctx._merc && ctx._merc.mercId === id) {
      for (const [statId, val] of ctx._merc.stats) {
        if (!unit.stats.has(statId)) {
          unit.stats.set(statId, val)
        }
      }
    }
  }
  return unit
}

/**
 * Resolves a world unit for generic unit-targeted events (`UnitMode`, `StateSet`, `StateEnd`, etc.).
 * - Container-owned items (`!this._containers.ground.has(id)`) reside exclusively in `this._containers`
 *   and must never be instantiated as phantom world units at `(0, 0)` in `this._units`.
 * - Unknown monsters (`!this._units.has('monster:' + id)`) must NEVER be fabricated with `classId = 0`
 *   (`skeleton1`) per 1.13c `D2Client.dll` (`D2CLIENT_FindServerSideUnit` `0x6FB54E20` -> `NULL` drops
 *   non-spawn monster S2C packets), except when the monster ID belongs to the local player's active
 *   mercenary or summoned pet whose `hcIdx > 0` was already registered via `0x81` / `0x7A`.
 */
export function ensureWorldOrGroundUnit(ctx: ClientWorldHostContext, unitType: UnitType, id: number): ClientUnit | undefined {
  const typeName = unitTypeFromId(unitType)
  if (typeName === 'item' && !ctx._containers.ground.has(id)) {
    return ctx.getUnit(unitType, id)
  }
  if (typeName === 'monster') {
    const existing = ctx.getUnit(unitType, id)
    if (existing) return existing
    if (
      (ctx.isOwnMercUnitId(id) || ctx.isOwnPetUnitId(id)) &&
      ctx.resolveKnownMonsterClassId(id) > 0
    ) {
      return ctx.ensureUnit(unitType, id)
    }
    return undefined
  }
  return ctx.ensureUnit(unitType, id)
}

export function applyUnitModeImmediate(ctx: ClientWorldHostContext, unit: ClientUnit, ev: Extract<ServerEvent, { readonly type: 'UnitMode' }>, nowMs?: number): void {
  applyUnitModeImmediateImpl.call(ctx, unit, ev, nowMs)
}

/**
 * Enqueues a unit-scoped S2C packet (`0x0C..0x10`, `0x4C..0x4D`, `0x67..0x6D`) onto `unit.queuedPackets`
 * (`unit+0xD8`) per `D2Client.dll 0x6FB5CE20 -> 0x6FB5BC60 / 0x6FB5BC40 -> 0x6FB59600 -> 0x6FB5C630` (#1708).
 * If the target unit does not exist in `g_pClientUnitTable`, the packet is dropped and `false` is returned.
 */
export function enqueueUnitPacket113c(ctx: ClientWorldHostContext, unitType: UnitType, unitId: number, ev: QueuedUnitPacket113c): boolean {
  const unit = ctx.getUnit(unitType, unitId)
  if (!unit) return false
  unit.queuedPackets.push(ev)
  return true
}

export function reset(ctx: ClientWorldHostContext): void {
  ctx._eventRevision += 1
  ctx.act = 0
  ctx.mapSeed = 0
  ctx.objectSeed = 0
  ctx.difficulty = 0
  ctx.hardcore = false
  ctx.clientExpansion = true
  ctx.expansion = true
  ctx.gameType = undefined
  ctx.ladder = false
  ctx.arenaFlags = 0
  ctx.areaId = 0
  ctx.loading = true
  ctx.selfId = 0
  ctx.frameCount = 0
  ctx.lastRttMs = null
  ctx._isSelfDead = false
  ctx._drainingQueuedUnitPacket = false
  ctx._self.reset()
  ctx._merc = null
  ctx._deadMercNameId = DEAD_MERC_NAME_ID_NONE
  ctx._deadMercReviveCost = 0
  ctx._mercHireList.length = 0
  ctx._dynamicRunewordRecords.clear()
  ctx._dynamicRunewordCount = 0
  ctx._pendingMercStats.clear()
  ctx._pets.clear()
  ctx._units.clear()
  ctx._monsters.clear()
  ctx._playerPathUnits.clear()
  ctx._setBonusStatesByPlayerId.clear()
  ctx._setBonusStatsCache.clear()
  ctx._playerFadedCache.clear()
  ctx._selfMoveVelCache = null
  ctx._selfLocomotionCache = null
  ctx.npcMotion.clear()
  ctx._containers.clear()
  ctx._revealedRooms.clear()
  ctx._revealedRoomSeeds.clear()
  ctx._revealedRoomSpatialBuckets.clear()
  ctx._revealedRoomEntries.length = 0
  ctx._hasRevealedTownRoom = false
  ctx._revealedRoomsIndexRev = -1
  ctx._revealedRoomsSeedRev += 1
  ctx._revealedAreaIdsCache = null
  ctx._waypoints.clear()
  ctx._waypointUnitId = null
  ctx._waypointMenuSeq = 0
  ctx._waypointOpen = false
  ctx._quests = new Uint16Array(48)
  ctx._hasQuestInfo = false
  ctx._gameQuestLog = new Uint16Array(48)
  ctx._questItemState = new Uint16Array(7)
  ctx._questHistory = new Uint8Array(41)
  ctx._gameQuestAvailability = new Uint8Array(37)
  ctx._hasGameQuestAvailability = false
  ctx._questStatus = null
  ctx._specialQuestEvent = 0
  ctx._gameQuests = new Uint16Array(48)
  ctx._questLog.reset()
  ctx._monsterPreloadRequests.length = 0
  ctx._hasPlayerQuests = false
  ctx._party.clear()
  ctx._detachedParty.clear()
  ctx._playerRelations.clear()
  ctx._corpses.clear()
  ctx._controlledUnit = null
  ctx._controlledUnitClassId = 0
  ctx._rosterSortSeq = 0
  ctx._petHostilityRefreshSeq = 0
  ctx._hasLoadedAct = false
  ctx._predictedSelfAuraState = null
  // Keep `_gameFlagsInitUiSeq` monotonic across `ClientWorld.reset()` so Game 2's S2C 0x01
  // always advances past `HudModel.lastConsumedGameFlagsInitUiSeq` and runs `HudManager.resetForInitUi()`.
  ctx._gameLogonSuccessCount = 0
  ctx._serverConnected = false
  ctx._compressionMode = null
  ctx._unloading = false
  ctx._unloadStartedAtMs = null
  ctx._loadDoneSeq = 0
  ctx._lastLogoutReason = null
  ctx._lastLogoutErrorCode = null
  ctx._environmentState = null
  ctx._environmentOverrideSeq = 0
  ctx._saveChunkBuf = null
  ctx._saveChunkOffset = 0
  ctx._saveChunkTotalSize = 0
  ctx._lastCompletedSave = null
  ctx._lastCompletedSaveValidD2s = false
  ctx._completedSaveSeq = 0
  ctx._trade.active = false
  ctx._trade.lastAction = 0
  ctx._trade.tradeState = 0
  ctx._trade.panelOpen = false
  ctx._trade.lastCloseResult = null
  ctx._trade.pendingModal = null
  ctx._trade.partnerId = undefined
  ctx._trade.partnerName = undefined
  ctx._trade.partnerGold = 0
  ctx._trade.selfGold = 0
  ctx._trade.selfAccepted = false
  ctx._trade.partnerAccepted = false
  ctx._trade.acceptDisabled = false
  ctx._trade.cancelPending = false
  ctx._trade.cancelStartedAtMs = undefined
  ctx._npcMessageList = null
  ctx._standaloneObjectBanner = null
  ctx._standaloneObjectBannerSeq = 0
  ctx._objectSpeechDialog = null
  ctx._objectSpeechDialogSeq = 0
  ctx._pre0x28WantsInteractUnitId = null
  ctx._itemAcceptState = 0
  ctx._itemAcceptTargetUnitId = 0
  ctx._inventoryMode = 0
  ctx._tradeIncomingBlocked = false
  ctx._pendingTradeOpenUiIds = null
  ctx._pendingTradeUiConflictPolicy = null
  ctx._pendingTradeSpeechOpen = false
  ctx._pendingTradeUiEffects = null
  ctx._pendingTradeReplies.length = 0
  ctx._pendingQuestOpenUiIds = null
  ctx._pendingQuestUiConflictPolicy = null
  ctx._pendingQuest50Effects = null
  ctx._pendingQuest5DEffects = null
  ctx._npcInteraction = { npcId: null, window: 'none', activeWindow: 'none', stashOpen: false, cubeOpen: false }
  ctx._awaitingArtisanConfirmNpcId = null
  ctx._pendingQuestObjectInteract = null
  ctx._pendingMeleeAttack = null
  ctx._lastQuestQolHint = null
  // D2Client.dll 0x6faf6a30: reset NPC welcome-back / intro-played flags and per-game room/sound/request state.
  ctx._npcTalkFlagsByAct.clear()
  ctx._npcIntroPlayedIds.clear()
  ctx._lastRoomChangeAreaId = 0
  ctx._wasPlayerInTown = false
  ctx._roomLosDrawFlag = false
  ctx._npcWelcomeBackFlags.clear()
  ctx._npcWelcomeBackConsumedIds.clear()
  ctx._npcGreetingConsumedIds.clear()
  ctx._pendingEntityUpdateRequests.length = 0
  ctx._pendingSkillFallback0x6FAC9030 = null
  ctx._lastCombatSoundTick = -100
  ctx._pendingCloseCancelablePanels = false
  ctx._closeCancelablePanelsSeq = 0
  ctx._equipmentRecalcSeq = 0
  ctx._remoteEquipmentRecalcSeq = 0
  ctx._levelItemSkillRefreshSeq = 0
  ctx._waitingForSkillUpdate = false
  ctx._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
  ctx._pendingCursorItemAssign = null
  ctx._warpFadeUntilMs = 0
  ctx._lastSelfDriftCheck = null
  ctx._npcInfoByUnitId.clear()
  ctx._pendingWantsInteractUnitIds.clear()
  ctx._lastNpcTransaction = null
  ctx._npcShopPendingTx = { awaitingRemoval: false, result: 0, itemId: 0 }
  ctx._npcShopCooldownUntilMs = 0
  ctx._npcShopLastSendMs = 0
  ctx._npcShopLastAbortMs = 0
  ctx._npcShopAbortCount = 0
  ctx._npcShopRefreshSeq = 0
  ctx._npcTxnWaitActive = false
  ctx._npcTxnHardTimeoutMs = 0
  ctx._nihlathakIdlePlayed = false
  ctx._nihlathakIdleArmed = false
  ctx._nihlathakIdleDeadlineMs = 0
  ctx._s2cReplayShopOpen = false
  ctx._chatLog.length = 0
  ctx._activeChatStream.length = 0
  ctx._lastChatNotifyFrame = -1
  ctx._nextChatEntryId = 1
  ctx._lastWhisperTarget = null
  ctx._lastOutgoingWhisperTarget = null
  ctx._squelchedPlayerIds.clear()
  ctx._ignoredPlayerIds.clear()
  ctx._squelchedPlayerNames.clear()
  ctx._ignoredPlayerNames.clear()
  ctx._portals.clear()
  ctx._nextMissileId = 0x70000000
  ctx._nextOverlayId = 1
  ctx._lastLocalCastSkillId = -1
  ctx._lastLocalCastAtMs = -1000
  ctx._simTimeMs = 0
  ctx._timeMs = 0
  ctx._tickAccumulatorMs = 0
  ctx._notedCommands = new WeakSet<object>()
  ctx._overrideSetBits.clear()
  ctx._overrideClearBits.clear()
  ctx._explicitBlockedBits.clear()
  ctx._dynamicSubTileCollisionBits.clear()
  ctx._objectCollisionFootprints.clear()
  ctx._staticPathUnits.clear()
  ctx._smoothingSnapKeys.clear()
  ctx._smoothingSnapKeysTick = -1
  ctx._collisionRevision++
  ctx._pendingBeltPickupItemIds.clear()
  ctx._pendingGambleIdentifyItemIds.length = 0
  ctx._pendingGambleBuyCount = 0
  ctx._worldstoneShakeArmed = false
  ctx._worldstoneShakeSpawned = false
  const wasShakeSoundActive = ctx._screenShakeSoundActive
  const shakeUnitId = ctx._screenShakeSoundUnitId || ctx.selfId || 1
  ctx._screenShakeSoundActive = false
  ctx._screenShakeSoundVol = 0
  ctx._screenShakeSoundUnitId = 0
  ctx._soundRequests.length = 0
  if (wasShakeSoundActive) {
    ctx._soundRequests.push({
      kind: 'unit-sound-stop',
      soundId: 0x1c4,
      unitId: shakeUnitId,
      unit: { unitType: 'player', id: shakeUnitId, isLocalPlayer: true },
      local: true,
    })
  }
  // Missile ids restart at 0x70000000: stop every running travel sound now so a reused id cannot keep it (#991).
  for (const entityId of ctx._soundMissileIds) {
    ctx._soundRequests.push({ kind: 'missile-destroy', entityId })
  }
  ctx._soundMissileIds.clear()
  for (const objectId of ctx._soundLoopObjectIds) {
    ctx._soundRequests.push({
      kind: 'unit-loop-stop',
      unit: { unitType: 'object', id: objectId },
    })
  }
  ctx._soundLoopObjectIds.clear()
  ctx._deadSoundUnitIds.clear()
  ctx._speechPendingCount = 0
  ctx._clockMs = null
  ctx._clockExplicit = false
  ctx._questFxSeed = { lo: 1, hi: LIGHT_SEED_HI }
  ctx._screenShake = {
    active: false,
    startMs: 0,
    rampUpMs: 0,
    sustainMs: 0,
    rampDownMs: 0,
    amplitude: 0,
    offsetX: 0,
    offsetY: 0,
  }
}
