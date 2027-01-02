/**
 * `UnitMove` event handler.
 */

import {
  map0x0DCodeToPlrMode,
  unitTypeFromId,
  unitTypeToId,
  type NpcCommandPayload113c,
} from '../../../netproto/index.ts'
import {
  PATH_GetXPosition,
  PATH_GetYPosition,
  PATHTYPE_KNOCKBACK_CLIENT,
  PATHTYPE_TOWARD,
} from '../../../common/path/index.ts'
import { OBJECTS_TXT_113C } from '../../../common/world/objects-txt-113c.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { isMonsterUndead113c, SANCTUARY_AURA_113C } from '../world-missile-stepper.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import type { UnitMoveEventInput } from './event-types.ts'
import {
  applyMonsterNoFhrHit0x6FAFE14D,
  resolveMonsterNpcLifeFromArgs113c,
  syncMonsterLifeStat6AndRoster113c,
} from './shared-monster-helpers.ts'
import {
  applyElementalHitClassOverlay0x6FADA590,
  applyShrineOperateFx,
  applyUnitDriftCheck0x6FADA1B0,
  clearRevivedCorpseMarks113c,
  isSelfStaminaExhausted,
  syncShrineInit0x6FAD46F0,
} from './shared-unit-helpers.ts'

export function handleUnitMove(world: ClientWorldInternal, ev: UnitMoveEventInput, nowMs?: number): void {
  const evAny = ev
  const uId = typeof ev.id === 'number' ? ev.id : Number(evAny.unitId ?? evAny.unit?.id ?? 0)
  const rawUnitType = ev.unitType ?? evAny.unit?.unitType
  const uType = typeof rawUnitType === 'number' ? unitTypeFromId(rawUnitType) : (rawUnitType ?? 'player')
  if (
    !world._drainingQueuedUnitPacket &&
    (world.deferUnitPackets113c || evAny.deferToUnitQueue113c === true)
  ) {
    // S2C 0x0F, 0x10, 0x67, 0x68, 0x6D (D2Client 0x6fb5ce20 -> 0x6fb5bc60 / 0x6fb5bc40 -> 0x6fb5c630, #1708):
    // look up the existing unit via D2CLIENT_FindServerSideUnit (0x6fb59600); if not found, drop the packet.
    // Otherwise append to the per-unit FIFO packet queue (unit+0xd8) to be drained at the end of the unit's
    // 25 Hz tick (0x6fadb1e0 -> 0x6fb5bc20).
    world.enqueueUnitPacket113c(uType, uId, ev)
    return
  }
  // S2C 0x0F / 0x10 (D2Client.dll 0x6fb5cf0b..0x6fb5cf32): lookup miss drops the packet with no phantom unit.
  const is0x0F = ev.source === 0x0f
  const is0x10 = ev.source === 0x10
  const unit = is0x0F || is0x10 ? world.getUnit(uType, uId) : world.ensureWorldOrGroundUnit(uType, uId)
  if (!unit) return
  if (unit.unitType === 'monster') {
    world._monsters.set(unit.id, unit)
  }
  if (is0x0F && ev.hitClass !== undefined) {
    unit.hitClass = ev.hitClass
  }
  if ((is0x0F || is0x10) && unit.unitType === 'monster') {
    const npcUnit =
      world.npcMotion.getUnit(uId) ??
      world.npcMotion.spawnMonster({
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
    // D2Client.dll 0x6fb5f542 (0x0F) / 0x6fb5f4e9 (0x10): drift check (currentX, currentY, flag=0) before 0x6fada750.
    if (ev.from && ev.from.x !== 0 && ev.from.y !== 0) {
      world.npcMotion.runDriftCheck0x6FADA1B0(npcUnit, ev.from.x, ev.from.y)
    }
    const wasDeadMon = unit.dead
    const cmd = ev.moveType ?? (is0x10 ? 0x00 : 0x01)
    const s0 = is0x10 ? (ev.rawTargetType ?? (ev.target ? unitTypeToId(ev.target.unitType) : 0)) : ev.to.x
    const s1 = is0x10 ? (ev.rawTargetId ?? ev.target?.id ?? 0) : ev.to.y
    const s2 = is0x10 ? 0 : (ev.hitClass ?? 0)
    const args: [number, number, number, number, number, number, number] = [s0, s1, s2, 0, 0, 0, 0]
    const monCmdLife = resolveMonsterNpcLifeFromArgs113c(undefined, cmd, args)
    if (cmd === 0x13) {
      // Non-FHR hit (0x6fafe14d): preserves castState/mode, updates monsterData17 bit 0 & stat 6 when low7 > 0.
      applyMonsterNoFhrHit0x6FAFE14D(world, unit, npcUnit, s0 & 0xff, s1 & 0xff)
      world.emitMonsterModeSound(unit, 13)
      if (!unit.dead) world.triggerMonsterGetHitFx(unit)
      syncMonsterLifeStat6AndRoster113c(world, unit, monCmdLife, false)
    } else {
      world.clearUnitCastState(unit)
      world.npcMotion.executeCmd0x6FAFDC70(npcUnit, cmd, args)
      world.syncClientUnitFromNpcMotion(npcUnit)
      const isMonDead = unit.dead || cmd === 0x08 || cmd === 0x09
      if (!wasDeadMon && isMonDead) {
        unit.diedAtMs = world._timeMs
        world.triggerMonsterDeathFx(unit)
      } else if (!unit.dead && cmd === 0x06) {
        world.triggerMonsterGetHitFx(unit)
      }
      syncMonsterLifeStat6AndRoster113c(world, unit, monCmdLife, isMonDead)
    }
    return
  }
  if ((is0x0F || is0x10) && unit.unitType !== 'monster') {
    // D2Client.dll 0x6fb5f542 (0x0F) / 0x6fb5f4e9 (0x10): run 0x6fada1b0 drift check (flag=0) BEFORE 0x6fada750.
    if (ev.from && ev.from.x !== 0 && ev.from.y !== 0) {
      applyUnitDriftCheck0x6FADA1B0(world, unit, ev.from.x, ev.from.y, 0)
    }
    const rawMsg = ev.moveType
    const msg0 = is0x10 ? (ev.rawTargetType ?? (ev.target ? unitTypeToId(ev.target.unitType) : 0)) : ev.to.x
    const msg1 = is0x10 ? (ev.rawTargetId ?? ev.target?.id ?? 0) : ev.to.y
    if (unit.unitType === 'object') {
      // D2Client.dll 0x6fb5f554 (0x0F) / 0x6fb5f4fb (0x10) -> 0x6fada750 -> 0x6fad5ce0 (ObjectEvent):
      // validate object mode against Objects.txt Lit[0..7] bounds matching 0x0C/0x0D/0x0E.
      if (rawMsg === 3) {
        const objRec0f =
          Number.isInteger(unit.classId) &&
          unit.classId >= 0 &&
          unit.classId < OBJECTS_TXT_113C.length
            ? OBJECTS_TXT_113C[unit.classId]
            : undefined
        const maxModes0f = objRec0f?.lit.length ?? 8
        if (Number.isInteger(msg1) && msg1 >= 0 && msg1 < maxModes0f) {
          unit.mode = msg1
          world.updateObjectCollisionFootprint(unit)
          syncShrineInit0x6FAD46F0(world, unit)
        }
      } else if (rawMsg === 0x15) {
        applyShrineOperateFx.call(world, unit, msg0)
      }
      return
    }
    if (unit.unitType === 'item') {
      // D2Client.dll 0x6fada786 -> 0x6fb31d30: only eventCode === 2 sets mode = msg[1] and UNITFLAG_SELECTABLE (0x02).
      if (rawMsg === 2) {
        unit.mode = msg1 >>> 0
        unit.flags = msg0 !== 0 ? (unit.flags | 0x02) >>> 0 : (unit.flags & ~0x02) >>> 0
      }
      return
    }
    if (unit.unitType === 'missile' || unit.unitType === 'tile') {
      return
    }
    if (
      unit.unitType === 'player' &&
      rawMsg !== undefined &&
      rawMsg !== 0x00 &&
      rawMsg !== 0x01 &&
      rawMsg !== 0x17 &&
      rawMsg !== 0x18
    ) {
      if (rawMsg === 0x13) {
        // D2Client.dll 0x6fb5f552 / 0x6fb5f4fb -> 0x6fac984f / 0x6fac9a0d..0x6fac9ac2: delegate to shared cmd 0x13
        // path so non-FHR hit attaches elemental overlay, emits sounds, AND runs flag-1 drift check on msg coords.
        world.applyUnitModeImmediate(
          unit,
          {
            type: 'UnitMode',
            source: 0x0d,
            unitType: 0,
            id: unit.id,
            rawCmd: 0x13,
            at: { x: msg0, y: msg1 },
            ...(ev.hitClass !== undefined ? { hitClass: ev.hitClass } : {}),
          },
          nowMs,
        )
        return
      }
      const mappedMode = map0x0DCodeToPlrMode(rawMsg, isTownLevel(world.areaId))
      if (mappedMode !== undefined) {
        world.applyUnitModeImmediate(
          unit,
          {
            type: 'UnitMode',
            source: 0x0d,
            unitType: 0,
            id: unit.id,
            rawCmd: rawMsg,
            mode: mappedMode,
            at: { x: msg0, y: msg1 },
            ...(ev.hitClass !== undefined ? { hitClass: ev.hitClass } : {}),
          },
          nowMs,
        )
        if (rawMsg === 0x14) {
          unit.targetX = msg0
          unit.targetY = msg1
          unit.moveMode = 'knockback'
          unit.moving = Math.hypot(msg0 - unit.x, msg1 - unit.y) > 1e-4
        }
      }
      // 0x02 / 0x15 / 0x16 / invalid: do not misclassify as run or walk locomotion.
      return
    }
    if (
      unit.unitType === 'player' &&
      !unit.dead &&
      (unit.flags & 0x10000) === 0 &&
      unit.mode !== 0 &&
      unit.mode !== 17 &&
      is0x10 &&
      (rawMsg === 0x00 || rawMsg === 0x18)
    ) {
      // D2Client.dll 0x6fac9963 (0x00) / 0x6fac99a2 (0x18) -> 0x6fada070(unit, msg[0], msg[1]):
      // if target unit lookup fails, jump to 0x6fac98fa -> NU (1) / TN (5) with moving = false.
      const resolvedTarget =
        ev.target !== undefined ? world.getUnit(ev.target.unitType, ev.target.id) : undefined
      const isSelfTarget =
        ev.target !== undefined &&
        unitTypeFromId(ev.target.unitType) === 'player' &&
        world.selfId !== 0 &&
        ev.target.id === world.selfId
      if (!resolvedTarget && !isSelfTarget) {
        const inTown = isTownLevel(world.areaId)
        world.clearUnitCastState(unit)
        unit.targetUnit = undefined
        unit.moveMode = 'stop'
        unit.moving = false
        unit.mode = inTown ? 5 : 1
        if (world.selfId !== 0 && unit.id === world.selfId) {
          world._self.mode = unit.mode
          world._self.moving = false
        }
        return
      }
    }
  }
  if ((unit.dead || (unit.flags & 0x10000) !== 0) && unit.unitType !== 'monster') {
    return
  }
  const wasDead = unit.dead
  const now = world.resolveEventNowMs(nowMs)
  const moveMode = ev.mode ?? evAny.moveMode ?? 'walk'
  if (unit.unitType === 'monster' && wasDead) {
    const stopLife =
      typeof evAny.lifePct === 'number'
        ? evAny.lifePct
        : ev.npc?.opcode === 0x6d && typeof ev.npc.s[2] === 'number'
          ? ev.npc.s[2]
          : undefined
    const isExplicitStopResurrect =
      (moveMode === 'stop' || ev.npc?.cmd === 0x07) &&
      (unit.mode === 12 || unit.states.has(96)) &&
      stopLife !== undefined &&
      stopLife > 0
    if (!isExplicitStopResurrect) {
      // D2Client.dll 0x6fb5f309..0x6fb5f320: 0x6D increments base stat 0x148 unconditionally
      // before 0x6fada750(cmd=7), with no dead/mode/life gate.
      if (ev.npc?.opcode === 0x6d) {
        const nextPierceIdx = ((unit.stats.getBase(0x148, 0) | 0) + 1) | 0
        unit.stats.set(0x148, nextPierceIdx, 0)
        const npcFor148 = world.npcMotion.getUnit(uId)
        if (npcFor148) {
          npcFor148.stat148 = nextPierceIdx
        }
      }
      return
    }
    unit.reviveMonster(stopLife, 1)
    world.npcMotion.reviveMonster(uId, stopLife, 1)
    unit.diedAtMs = undefined
    world._deadSoundUnitIds.delete(unit.id)
    clearRevivedCorpseMarks113c(unit)
  }
  if (!unit.dead && typeof evAny.lifePct === 'number' && evAny.lifePct > 0) {
    unit.lifePct = evAny.lifePct
  }
  // Preserve active castState on monster cmd 0x13 (0x6fafdcf9/0x6fafe14d non-FHR hit) and early
  // player stop UnitMove packets (#1377); 0x6D NPCStop (cmd 7) NEVER rolls back monster Neutral mode.
  const isMonsterNpcCmd13 = unit.unitType === 'monster' && ev.npc?.cmd === 0x13
  const preserveActiveCast =
    isMonsterNpcCmd13 ||
    (unit.unitType === 'player' &&
      moveMode === 'stop' &&
      unit.castState !== undefined &&
      now < unit.castState.untilMs &&
      (!unit.castState.missileSpawned || now - unit.castState.startedAtMs <= 250))
  if (!preserveActiveCast && unit.castState !== undefined) {
    world.clearUnitCastState(unit)
  }

  if (unit.unitType === 'monster') {
    if (unit.x === 0 && unit.y === 0) {
      if (ev.from && (ev.from.x !== 0 || ev.from.y !== 0)) {
        unit.x = ev.from.x
        unit.y = ev.from.y
      } else if (ev.npc?.driftCheckAt && (ev.npc.driftCheckAt.x !== 0 || ev.npc.driftCheckAt.y !== 0)) {
        unit.x = ev.npc.driftCheckAt.x
        unit.y = ev.npc.driftCheckAt.y
      } else if (ev.to.x !== 0 || ev.to.y !== 0) {
        unit.x = ev.to.x
        unit.y = ev.to.y
      } else if (
        (world.isOwnMercUnitId(uId) || world.isOwnPetUnitId(uId)) &&
        (world._self.x !== 0 || world._self.y !== 0)
      ) {
        unit.x = world._self.x
        unit.y = world._self.y
      }
    }
    const existingNpc = world.npcMotion.getUnit(uId)
    if (!existingNpc) {
      world.npcMotion.spawnMonster({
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
    } else if (
      existingNpc.pDynamicPath &&
      PATH_GetXPosition(existingNpc.pDynamicPath) === 0 &&
      PATH_GetYPosition(existingNpc.pDynamicPath) === 0 &&
      (unit.x !== 0 || unit.y !== 0)
    ) {
      world.npcMotion.reassignMonster(uId, unit.x, unit.y)
    }
    if (!isMonsterNpcCmd13) {
      if (ev.velocityPercent !== undefined) {
        unit.velocityPercent = ev.velocityPercent
      }
      if (ev.pathType !== undefined) {
        unit.pathType = ev.pathType
      }
      unit.targetUnit = moveMode === 'stop' ? undefined : ev.target
    }
    let npcPayload: NpcCommandPayload113c
    if (ev.npc !== undefined) {
      npcPayload = ev.npc
    } else if (moveMode === 'stop') {
      const stopX = Math.round(ev.to.x)
      const stopY = Math.round(ev.to.y)
      npcPayload = {
        opcode: 0x6d,
        cmd: 0x07,
        s: [stopX, stopY, unit.lifePct || 128, 2, 0, 4, 0],
        driftCheckAt: { x: stopX, y: stopY },
      }
    } else if (ev.target !== undefined) {
      // Preserve exact 1.13c target unit type 0..5 (never fold object/missile/item/tile into monster 1).
      const targetTypeId = unitTypeToId(ev.target.unitType)
      npcPayload = {
        opcode: 0x68,
        cmd: moveMode === 'run' ? 0x18 : 0x00,
        s: [
          targetTypeId,
          ev.target.id,
          1,
          ev.pathType ?? PATHTYPE_TOWARD,
          ev.velocityPercent ?? 0,
          14,
          0,
        ],
        driftCheckAt:
          ev.from && (ev.from.x !== 0 || ev.from.y !== 0)
            ? { x: Math.round(ev.from.x), y: Math.round(ev.from.y) }
            : null,
      }
    } else if (moveMode === 'knockback') {
      const kbX = Math.round(ev.to.x)
      const kbY = Math.round(ev.to.y)
      const kbDist = Math.max(1, Math.round(Math.hypot(kbX - unit.x, kbY - unit.y)))
      npcPayload = {
        opcode: 0x67,
        cmd: 0x14,
        s: [kbX, kbY, kbDist, PATHTYPE_KNOCKBACK_CLIENT, 0, 128, 0],
        driftCheckAt: null,
      }
    } else {
      npcPayload = {
        opcode: 0x67,
        cmd: moveMode === 'run' ? 0x17 : 0x01,
        s: [
          Math.round(ev.to.x),
          Math.round(ev.to.y),
          1,
          ev.pathType ?? PATHTYPE_TOWARD,
          ev.velocityPercent ?? 0,
          14,
          0,
        ],
        driftCheckAt:
          ev.from && (ev.from.x !== 0 || ev.from.y !== 0)
            ? { x: Math.round(ev.from.x), y: Math.round(ev.from.y) }
            : null,
      }
    }
    // #119 Sanctuary (Issue #1277): when an undead monster is knocked back (cmd === 0x14 only;
    // 0x09=DD, 0x0E/0x0F=S2, 0x13=special are NOT knockback in D2Client.dll 0x6fb82e68)
    // while Sanctuary (state 47/100) is active on the monster or a nearby player, ensure tgtoverlay='cast_undead' (#79)
    // and cltmissilea='sanctuarybolt' are attached on the pulse frame.
    if (
      (ev.npc !== undefined ? ev.npc.cmd === 0x14 : moveMode === 'knockback') &&
      isMonsterUndead113c(unit)
    ) {
      let sanctuaryOwnerId: number | undefined
      if (unit.states.has(47) || unit.states.has(100) || world._self.states.has(47)) {
        sanctuaryOwnerId = world.selfId || 1
      } else {
        for (const u of world._units.values()) {
          if (u.unitType === 'player' && (u.states.has(47) || u.states.has(100))) {
            sanctuaryOwnerId = u.id
            break
          }
        }
      }
      if (sanctuaryOwnerId !== undefined) {
        if (!unit.overlays.some((o) => o.token === SANCTUARY_AURA_113C.tgtOverlay)) {
          world.attachUnitOverlay(unit, SANCTUARY_AURA_113C.tgtOverlay, false)
        }
        let hasBolt = false
        for (const u of world._units.values()) {
          if (
            u.unitType === 'missile' &&
            u.missileKey === SANCTUARY_AURA_113C.cltMissileA
          ) {
            const dx = u.x - unit.x
            const dy = u.y - unit.y
            if (dx * dx + dy * dy <= 4) {
              hasBolt = true
              break
            }
          }
        }
        if (!hasBolt) {
          const bolt = world.spawnMissileByKey(
            SANCTUARY_AURA_113C.cltMissileA,
            unit.x,
            unit.y,
            unit.x,
            unit.y,
            {
              ownerType: 'player',
              ownerId: sanctuaryOwnerId,
              sourceSkillId: SANCTUARY_AURA_113C.skillId,
              skillLevel: 1,
            },
          )
          bolt.vx = 0
          bolt.vy = 0
        }
      }
    }
    // D2Client.dll 0x6fb5f309..0x6fb5f320 (S2C 0x6D NPCStop): unconditionally increment base
    // stat 0x148 (328, pierce_idx) via D2Common.#10587 (GetUnitBaseStat) -> inc -> #10887 before 0x6fada750(cmd=7).
    if (npcPayload.opcode === 0x6d) {
      const prevPierceIdx = unit.stats.getBase(0x148, 0) | 0
      unit.stats.set(0x148, (prevPierceIdx + 1) | 0, 0)
      const npcFor148 = world.npcMotion.getUnit(uId)
      if (npcFor148) {
        npcFor148.stat148 = prevPierceIdx
      }
    }
    world.npcMotion.applyCommandForUnit(uId, npcPayload)
    if (isMonsterNpcCmd13) {
      world.emitMonsterModeSound(unit, 13)
      if (!unit.dead) {
        world.triggerMonsterGetHitFx(unit)
      }
    }
    const npcCmdLife =
      npcPayload.opcode === 0x6d || ev.npc !== undefined
        ? resolveMonsterNpcLifeFromArgs113c(npcPayload.opcode, npcPayload.cmd, npcPayload.s)
        : undefined
    const moveLifeByte =
      typeof evAny.lifePct === 'number' && evAny.lifePct > 0
        ? evAny.lifePct
        : npcCmdLife !== undefined && npcCmdLife > 0
          ? npcCmdLife
          : undefined
    if (moveLifeByte !== undefined && !unit.dead) {
      unit.lifePct = moveLifeByte
    }
    syncMonsterLifeStat6AndRoster113c(
      world,
      unit,
      moveLifeByte ?? npcCmdLife,
      npcCmdLife === 0 || unit.dead,
      { reviveRosterFlags: true },
    )
    if (unit.mode === 0 || unit.mode === 3 || unit.mode === 13) {
      // D2Client.dll 0x6FADA6C0 -> 0x6FADA590: monster DT(0)/GH(3)/KB(13) elemental hit-class overlays.
      const monHitClass = ev.hitClass ?? unit.hitClass ?? 0
      if (monHitClass !== 0) {
        applyElementalHitClassOverlay0x6FADA590(world, unit, monHitClass)
      }
    }
    if (wasDead && !unit.dead) {
      unit.deathFxTriggered = false
      world._deadSoundUnitIds.delete(unit.id)
      clearRevivedCorpseMarks113c(unit)
      if (unit.lifePct <= 0) {
        unit.lifePct =
          typeof evAny.lifePct === 'number' && evAny.lifePct > 0
            ? evAny.lifePct
            : npcPayload.opcode === 0x6d && npcPayload.s[2] && npcPayload.s[2] > 0
              ? npcPayload.s[2]
              : 128
      }
      const existingPet = world._pets.get(unit.id)
      if (existingPet) {
        existingPet.isDead = false
        if (existingPet.lifePct <= 0) {
          existingPet.lifePct = unit.lifePct
          existingPet.lifePctScale = 128
        }
      }
    }
    return
  }

  const isSelfPlayer =
    unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  if (
    isSelfPlayer &&
    unit.x === 0 &&
    unit.y === 0 &&
    (world._self.x !== 0 || world._self.y !== 0)
  ) {
    unit.x = world._self.x
    unit.y = world._self.y
  }
  // D2Client.dll 0x6fac9939 (0x01) / 0x6fac9973 (0x17): move-to-location (0x6fada040(msg[0], msg[1])),
  // never move-to-target — do not attach targetUnit, overwrite coords from an unrelated unit, or force moving.
  const is0x10LocCmd = is0x10 && (ev.moveType === 0x01 || ev.moveType === 0x17)
  const effectiveTarget = is0x10LocCmd ? undefined : ev.target
  const isSelfActiveTargetChase =
    isSelfPlayer &&
    moveMode !== 'stop' &&
    (world._pendingMeleeAttack !== null || effectiveTarget !== undefined)
  const isRemotePlayer = unit.unitType === 'player' && !isSelfPlayer
  const snapLimit =
    moveMode === 'knockback'
      ? 10
      : isRemotePlayer
        ? 15
        : moveMode === 'run'
          ? 7
          : 5

  if (!is0x0F && !is0x10) {
    if (ev.from && (ev.from.x !== 0 || ev.from.y !== 0)) {
      if (unit.x === 0 && unit.y === 0) {
        unit.x = ev.from.x
        unit.y = ev.from.y
      } else {
        const maxDelta = Math.max(Math.abs(ev.from.x - unit.x), Math.abs(ev.from.y - unit.y))
        if (maxDelta > snapLimit) {
          unit.x = ev.from.x
          unit.y = ev.from.y
        }
      }
    } else if (moveMode === 'stop' || (unit.x === 0 && unit.y === 0)) {
      if (ev.to.x !== 0 || ev.to.y !== 0) {
        unit.x = ev.to.x
        unit.y = ev.to.y
      }
    }
  }
  let targetX =
    is0x10LocCmd && ev.rawTargetType !== undefined ? ev.rawTargetType : ev.to.x
  let targetY =
    is0x10LocCmd && ev.rawTargetId !== undefined ? ev.rawTargetId : ev.to.y
  if (
    effectiveTarget &&
    ((targetX === 0 && targetY === 0) ||
      (ev.from !== undefined && targetX === ev.from.x && targetY === ev.from.y))
  ) {
    const targetUnit = world.getUnit(effectiveTarget.unitType, effectiveTarget.id)
    if (targetUnit && (targetUnit.x !== 0 || targetUnit.y !== 0)) {
      targetX = targetUnit.x
      targetY = targetUnit.y
    } else if (
      unitTypeFromId(effectiveTarget.unitType) === 'player' &&
      world.selfId !== 0 &&
      effectiveTarget.id === world.selfId &&
      (world._self.x !== 0 || world._self.y !== 0)
    ) {
      targetX = world._self.x
      targetY = world._self.y
    }
  }
  const effectiveMoveMode =
    isSelfPlayer && moveMode === 'run' && isSelfStaminaExhausted(world) ? 'walk' : moveMode
  unit.targetX = targetX
  unit.targetY = targetY
  if (!preserveActiveCast) {
    unit.targetUnit = effectiveMoveMode === 'stop' ? undefined : effectiveTarget
  }
  unit.moveMode = effectiveMoveMode
  unit.moving =
    effectiveMoveMode !== 'stop' &&
    (Math.hypot(targetX - unit.x, targetY - unit.y) > 1e-4 || effectiveTarget !== undefined)
  if (ev.velocityPercent !== undefined) {
    unit.velocityPercent = ev.velocityPercent
  } else if (unit.unitType === 'player') {
    unit.velocityPercent = undefined
  }
  if (ev.pathType !== undefined) {
    unit.pathType = ev.pathType
  }
  if (unit.moveMode !== 'stop' || Math.hypot(targetX - unit.x, targetY - unit.y) > 0.15) {
    if (targetX !== 0 || targetY !== 0) {
      unit.faceToward(targetX, targetY, false)
    }
  }
  if (unit.unitType === 'player' && unit.mode !== 0 && unit.mode !== 17) {
    const inTown = isTownLevel(world.areaId)
    if (effectiveMoveMode === 'stop') {
      if (!preserveActiveCast) {
        unit.mode = inTown ? 5 : 1
      }
    } else if (effectiveMoveMode === 'run') {
      unit.mode = 3
    } else if (effectiveMoveMode === 'knockback') {
      unit.mode = 19
    } else {
      unit.mode = inTown ? 6 : 2
    }
    if (effectiveMoveMode !== 'stop') {
      unit.castState = undefined
      unit.activeSeqMode = undefined
    } else if (unit.mode !== 18) {
      unit.activeSeqMode = undefined
    }
    if (unit.mode === 2 || unit.mode === 3 || unit.mode === 6) {
      const speedInfo = world.resolvePlayerAnimSpeed(unit.mode, unit.id)
      unit.modeDurationMs = undefined
      unit.modeUntilMs = undefined
      unit.animStepSpeed256 = speedInfo.stepSpeed256
      unit.animEffRate = speedInfo.effRate
      if (isSelfPlayer) {
        world._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
      }
    }
  }
  if (isSelfPlayer) {
    if (is0x0F || is0x10 || (isSelfActiveTargetChase && (unit.x !== 0 || unit.y !== 0))) {
      // 0x0F / 0x10 already ran 0x6fada1b0 drift check; never blindly overwrite _self.x/y with ev.from.
      world._self.x = unit.x
      world._self.y = unit.y
    } else if (ev.from && (ev.from.x !== 0 || ev.from.y !== 0)) {
      world._self.x = ev.from.x
      world._self.y = ev.from.y
    } else if (ev.to.x !== 0 || ev.to.y !== 0) {
      world._self.x = ev.to.x
      world._self.y = ev.to.y
    }
    if (targetX !== 0 || targetY !== 0) {
      world._self.targetX = targetX
      world._self.targetY = targetY
    }
    world._self.mode = unit.mode
    world._self.moving =
      moveMode !== 'stop' && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)
  }
}
