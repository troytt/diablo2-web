/**
 * Immediate monster `UnitMode` application helper (`applyMonsterUnitModeImmediate`).
 */

import {
  unitTypeFromId,
  type ServerEvent,
  type UnitType,
  type UnitTypeId,
} from '../../../netproto/index.ts'
import { PATH_GetXPosition, PATH_GetYPosition } from '../../../common/path/index.ts'
import { applyClientMonsterInitOverlays113c } from '../monster-overlays-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { clearPredictedStates113c } from '../state-ids-113c.ts'
import { isMonsterOneShotMode, type ClientWorldInternal } from '../world-skill-state-tables.ts'
import type { ServerEventOf } from './event-types.ts'
import {
  applyMonsterNoFhrHit0x6FAFE14D,
  resolveMonsterNpcLifeFromArgs113c,
  syncMonsterLifeStat6AndRoster113c,
} from './shared-monster-helpers.ts'
import {
  applyElementalHitClassOverlay0x6FADA590,
  clearRevivedCorpseMarks113c,
} from './shared-unit-helpers.ts'

export function applyMonsterUnitModeImmediate(
  world: ClientWorldInternal,
  unit: ClientUnit,
  ev: ServerEventOf<'UnitMode'>,
  uId: number,
  wasDead: boolean,
  nowMs?: number,
): void {
  if (unit.x === 0 && unit.y === 0) {
    if (ev.at && (ev.at.x !== 0 || ev.at.y !== 0)) {
      unit.x = ev.at.x
      unit.y = ev.at.y
    } else if (ev.npc?.driftCheckAt && (ev.npc.driftCheckAt.x !== 0 || ev.npc.driftCheckAt.y !== 0)) {
      unit.x = ev.npc.driftCheckAt.x
      unit.y = ev.npc.driftCheckAt.y
    } else if (
      (world.isOwnMercUnitId(uId) || world.isOwnPetUnitId(uId)) &&
      (world._self.x !== 0 || world._self.y !== 0)
    ) {
      unit.x = world._self.x
      unit.y = world._self.y
    }
    if (unit.x !== 0 || unit.y !== 0) {
      unit.targetX = unit.x
      unit.targetY = unit.y
    }
  }
  let npcUnit = world.npcMotion.getUnit(uId)
  if (!npcUnit) {
    npcUnit = world.npcMotion.spawnMonster({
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
    npcUnit.pDynamicPath &&
    PATH_GetXPosition(npcUnit.pDynamicPath) === 0 &&
    PATH_GetYPosition(npcUnit.pDynamicPath) === 0 &&
    (unit.x !== 0 || unit.y !== 0)
  ) {
    world.npcMotion.reassignMonster(uId, unit.x, unit.y)
  }
  const is0x0C = ev.source === 0x0c
  const is0x0D = ev.source === 0x0d
  const resolved0x0CCmd = is0x0C ? (ev.rawCmd ?? 0x13) : undefined
  const isDeathOrCorpseCmd =
    ev.mode === 0 ||
    ev.mode === 12 ||
    ev.npc?.cmd === 0x08 ||
    ev.npc?.cmd === 0x09 ||
    resolved0x0CCmd === 0x08 ||
    resolved0x0CCmd === 0x09 ||
    (is0x0D && (ev.rawCmd === 0x08 || ev.rawCmd === 0x09))
  const isSettledCorpseOrRevived = unit.mode === 12 || unit.states.has(96)
  const rawCmd = ev.npc?.cmd ?? ev.rawCmd
  const isResurrectMode =
    ev.mode === 14 ||
    ((ev.mode === 1 || ev.mode === 8) &&
      (rawCmd === undefined ||
        rawCmd === 0x07 ||
        rawCmd === 0x0c ||
        rawCmd === 0x0d ||
        rawCmd === 0x15 ||
        rawCmd === 0x16))
  const isExplicitResurrect =
    !isDeathOrCorpseCmd &&
    isSettledCorpseOrRevived &&
    isResurrectMode &&
    (ev.lifePct === undefined || ev.lifePct > 0)
  if (wasDead && !isDeathOrCorpseCmd && !isExplicitResurrect) {
    return
  }
  const now = world.resolveEventNowMs(nowMs)
  // S2C 0x0C NPCGetHit (D2Client 0x6FB5F5F0 -> 0x6FADA750 cmd 0x13 @ 0x6FAFE14D) only refreshes the life byte,
  // pMonsterData+0x17 bit 0, and hit class: it never changes the anim mode, restarts the frame, or ends the running skill.
  const is0x0CCmd13 =
    (is0x0C && resolved0x0CCmd === 0x13) ||
    (!is0x0C && !is0x0D && ev.npc === undefined && ev.mode === undefined && ev.hitClass !== undefined)
  const isNpcCmd13 = ev.npc?.cmd === 0x13
  const isNpcNoOpCmd =
    ev.npc !== undefined && (ev.npc.cmd === 0x02 || ev.npc.cmd === 0x03 || ev.npc.cmd > 0x1d)
  const isDamageOnlyHit = is0x0CCmd13 || isNpcCmd13 || (is0x0D && ev.rawCmd === 0x13)
  const preserveActiveCast =
    isDamageOnlyHit ||
    (ev.mode === 1 &&
      ev.npc === undefined &&
      unit.castState !== undefined &&
      now < unit.castState.untilMs &&
      now - unit.castState.startedAtMs <= 150)
  if (!preserveActiveCast) {
    world.clearUnitCastState(unit)
  }
  if (ev.hitClass !== undefined) {
    unit.hitClass = ev.hitClass
  }
  if (wasDead && isExplicitResurrect) {
    const reviveLife = ev.lifePct !== undefined && ev.lifePct > 0 ? ev.lifePct : 128
    unit.reviveMonster(reviveLife, ev.mode!)
    world.npcMotion.reviveMonster(uId, reviveLife, ev.mode!)
    unit.diedAtMs = undefined
    world._deadSoundUnitIds.delete(unit.id)
    clearRevivedCorpseMarks113c(unit)
    applyClientMonsterInitOverlays113c(unit, () => world._nextOverlayId++)
  } else if (isDeathOrCorpseCmd) {
    unit.lifePct = 0
    npcUnit.lifeByte = 0
  } else if (ev.npc !== undefined) {
    if (
      (ev.npc.cmd === 0x06 || ev.npc.cmd === 0x07) &&
      ev.lifePct !== undefined &&
      ev.lifePct > 0
    ) {
      unit.lifePct = ev.lifePct
      npcUnit.lifeByte = ev.lifePct
    }
  } else if (!is0x0C && !is0x0D && ev.lifePct !== undefined && ev.lifePct > 0) {
    unit.lifePct = ev.lifePct
    npcUnit.lifeByte = ev.lifePct
  }
  if (ev.npc !== undefined) {
    world.npcMotion.applyCommandForUnit(uId, ev.npc)
    if (isNpcCmd13) {
      world.emitMonsterModeSound(unit, 13)
    }
  } else if (is0x0CCmd13) {
    // D2Client.dll 0x6fb5f5f0 -> 0x6fafe14d: pass full unmasked rawLife so bit 7 updates pMonsterData+0x17 bit 0.
    const rawLife = ev.rawLife ?? ev.lifePct ?? 0
    applyMonsterNoFhrHit0x6FAFE14D(world, unit, npcUnit, ev.hitClass ?? 0, rawLife)
    world.emitMonsterModeSound(unit, 13)
  } else if (is0x0C && resolved0x0CCmd !== undefined) {
    // Non-0x13 S2C 0x0C command: dispatch raw pkt[6] with msg = {u8@7, u8@8, 0..0} via 0x6fafdc70.
    world.npcMotion.executeCmd0x6FAFDC70(npcUnit, resolved0x0CCmd, [
      ev.hitClass ?? 0,
      ev.rawLife ?? ev.lifePct ?? 0,
      0,
      0,
      0,
      0,
      0,
    ])
    world.syncClientUnitFromNpcMotion(npcUnit)
  } else if (is0x0D && ev.rawCmd !== undefined) {
    // S2C 0x0D on a monster (0x6fb5f590 -> 0x6fada768 -> 0x6fafdc70): msg = {u16@7, u16@9, u8@11, 0..0}.
    if (ev.rawCmd === 0x13) {
      applyMonsterNoFhrHit0x6FAFE14D(world, unit, npcUnit, (ev.at?.x ?? 0) & 0xff, (ev.at?.y ?? 0) & 0xff)
    } else {
      world.npcMotion.executeCmd0x6FAFDC70(npcUnit, ev.rawCmd, [
        ev.at?.x ?? 0,
        ev.at?.y ?? 0,
        ev.hitClass ?? 0,
        0,
        0,
        0,
        0,
      ])
      world.syncClientUnitFromNpcMotion(npcUnit)
    }
  } else if (ev.mode === 0) {
    world.npcMotion.executeCmd0x6FAFDC70(npcUnit, 0x08, [
      0,
      0,
      0,
      2,
      0,
      4,
      ev.hitClass ?? 0,
    ])
    world.syncClientUnitFromNpcMotion(npcUnit)
  } else if (ev.mode === 12) {
    world.npcMotion.executeCmd0x6FAFDC70(npcUnit, 0x09, [
      0,
      0,
      0,
      2,
      0,
      4,
      ev.hitClass ?? 0,
    ])
    world.syncClientUnitFromNpcMotion(npcUnit)
  } else if (ev.mode === 3) {
    world.npcMotion.applyGetHitForUnit(uId, 3, ev.lifePct ?? unit.lifePct, ev.hitClass)
  } else if (ev.mode !== undefined && !preserveActiveCast) {
    if (ev.at && (ev.at.x !== 0 || ev.at.y !== 0)) {
      world.npcMotion.runDriftCheck0x6FADA1B0(npcUnit, ev.at.x, ev.at.y)
    }
    const forceRestart = isMonsterOneShotMode(ev.mode) || ev.mode === 14
    const restarted = world.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, ev.mode, forceRestart)
    npcUnit.lastAnimRestarted = false
    world.syncClientUnitFromNpcMotion(npcUnit, undefined, restarted)
  }
  if (!preserveActiveCast && !isNpcNoOpCmd && !unit.dead && !unit.castState) {
    const mMode = unit.mode
    if (
      mMode === 4 ||
      mMode === 5 ||
      mMode === 7 ||
      mMode === 8 ||
      mMode === 9 ||
      mMode === 10 ||
      mMode === 11 ||
      mMode === 14
    ) {
      let tx: number | undefined
      let ty: number | undefined
      type TargetRefLike = { readonly unitType?: UnitType | number | string | undefined; readonly id?: number | undefined }
      const evAny = ev as Extract<ServerEvent, { readonly type: 'UnitMode' }> & {
        readonly target?: TargetRefLike | undefined
        readonly targetUnit?: TargetRefLike | undefined
        readonly targetX?: number | undefined
        readonly targetY?: number | undefined
      }
      const npcExt = ev.npc as
        | (NonNullable<typeof ev.npc> & {
            readonly targetUnit?: TargetRefLike | undefined
            readonly targetX?: number | undefined
            readonly targetY?: number | undefined
          })
        | undefined
      const isTargetedNpcOpcode =
        (ev.npc?.opcode === 0x6a || ev.npc?.opcode === 0x6c) && Array.isArray(ev.npc.s)
      const npcTargetTypeValid =
        isTargetedNpcOpcode &&
        Number.isInteger(ev.npc!.s[0]) &&
        ev.npc!.s[0] >= 0 &&
        ev.npc!.s[0] <= 5
      const npcHasTargetUnit =
        npcTargetTypeValid &&
        typeof ev.npc!.s[1] === 'number' &&
        ev.npc!.s[1] > 0
      if (isTargetedNpcOpcode && !npcHasTargetUnit) {
        unit.targetUnit = undefined
      }
      const rawTargetRef =
        evAny.target ??
        evAny.targetUnit ??
        npcExt?.targetUnit ??
        (npcHasTargetUnit
          ? { unitType: ev.npc!.s[0] as UnitTypeId, id: ev.npc!.s[1] }
          : undefined)
      if (rawTargetRef && typeof rawTargetRef === 'object' && rawTargetRef.id !== undefined) {
        const tType = rawTargetRef.unitType ?? 0
        const isValidTargetType =
          typeof tType === 'string' ||
          (Number.isInteger(tType) && tType >= 0 && tType <= 5)
        if (isValidTargetType) {
          const resolvedType = tType as UnitType
          unit.targetUnit = { unitType: unitTypeFromId(resolvedType), id: Number(rawTargetRef.id) }
          const tUnit = world.getUnit(resolvedType, rawTargetRef.id)
          if (tUnit && (tUnit.x !== 0 || tUnit.y !== 0)) {
            tx = tUnit.x
            ty = tUnit.y
          } else if (
            (tType === 0 || tType === 'player') &&
            world.selfId !== 0 &&
            rawTargetRef.id === world.selfId &&
            (world._self.x !== 0 || world._self.y !== 0)
          ) {
            tx = world._self.x
            ty = world._self.y
          }
        } else {
          unit.targetUnit = undefined
        }
      }
      if (tx === undefined || ty === undefined) {
        if (typeof evAny.targetX === 'number' && typeof evAny.targetY === 'number') {
          tx = evAny.targetX
          ty = evAny.targetY
        } else if (
          typeof npcExt?.targetX === 'number' &&
          typeof npcExt?.targetY === 'number'
        ) {
          tx = npcExt.targetX
          ty = npcExt.targetY
        } else if (
          (ev.npc?.opcode === 0x69 || ev.npc?.opcode === 0x6b) &&
          Array.isArray(ev.npc.s) &&
          typeof ev.npc.s[0] === 'number' &&
          typeof ev.npc.s[1] === 'number' &&
          (ev.npc.s[0] !== 0 || ev.npc.s[1] !== 0)
        ) {
          tx = ev.npc.s[0]
          ty = ev.npc.s[1]
        }
      }
      world.spawnMonsterModeMissile(unit, mMode, tx, ty)
    } else if (unit._lastModeMissileMode !== undefined) {
      unit._lastModeMissileMode = undefined
    }
  }
  if (unit.mode === 0 || unit.mode === 3 || unit.mode === 13) {
    // D2Client.dll 0x6FADA6C0 -> 0x6FADA590: monster DT(0)/GH(3)/KB(13) elemental hit-class overlays.
    const monHitClass = ev.hitClass ?? unit.hitClass ?? 0
    if (monHitClass !== 0) {
      applyElementalHitClassOverlay0x6FADA590(world, unit, monHitClass)
    }
  }
  if (wasDead && !unit.dead) {
    unit.diedAtMs = undefined
    clearRevivedCorpseMarks113c(unit)
  }
  if (unit.dead) {
    if (!wasDead) {
      unit.diedAtMs = world._timeMs
    }
    unit.lifePct = 0
    unit.moveMode = 'stop'
    unit.targetX = unit.x
    unit.targetY = unit.y
    unit.targetUnit = undefined
    unit.setDirection(unit.direction)
    world.clearUnitCastState(unit)
    clearPredictedStates113c(unit)
    unit.modeDurationMs = undefined
    unit.modeUntilMs = undefined
    unit.animStepSpeed256 = undefined
    unit.animEffRate = undefined
  }
  // D2Client.dll 0x6fafe180..0x6fafe195: S2C 0x0C with low-7-bit life == 0 (rawLife 0x00 or 0x80)
  // skips SetUnitStat(6) and NEVER triggers death FX or marks merc/pet dead.
  const allowZeroLifeDeath = !is0x0C && !isDamageOnlyHit && !is0x0D
  const isZeroLifeKill = allowZeroLifeDeath && ev.lifePct !== undefined && ev.lifePct <= 0
  if (!wasDead && (unit.dead || ev.mode === 0 || ev.mode === 12 || isZeroLifeKill)) {
    world.triggerMonsterDeathFx(unit)
  } else if (
    !unit.dead &&
    (ev.mode === 3 || ev.npc?.cmd === 0x06 || isDamageOnlyHit)
  ) {
    world.triggerMonsterGetHitFx(unit)
  }
  const effectiveNpcLife =
    ev.npc !== undefined
      ? (resolveMonsterNpcLifeFromArgs113c(ev.npc.opcode, ev.npc.cmd, ev.npc.s) ??
          (ev.npc.cmd === 0x06 || ev.npc.cmd === 0x07 ? ev.lifePct : undefined))
      : ev.lifePct
  const hasEffectiveLife =
    effectiveNpcLife !== undefined && (allowZeroLifeDeath ? true : effectiveNpcLife > 0)
  const syncedLife = hasEffectiveLife ? (is0x0CCmd13 ? unit.lifePct : effectiveNpcLife) : undefined
  const isMonDeadMode = unit.dead || ev.mode === 0 || ev.mode === 12 || isZeroLifeKill
  syncMonsterLifeStat6AndRoster113c(
    world,
    unit,
    is0x0D ? undefined : syncedLife,
    isMonDeadMode,
    {
      skipMercStat6: is0x0CCmd13,
      skipStat6: is0x0CCmd13 || (ev.npc === undefined && !isMonDeadMode),
    },
  )
}
