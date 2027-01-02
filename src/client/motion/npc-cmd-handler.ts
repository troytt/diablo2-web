/**
 * Monster command dispatcher (`0x6FAFDC70`), get-hit handling (`0x0C`),
 * drift correction (`0x6FADA1B0`), and path-target helpers for {@link NpcMotion}.
 */
import {
  D2COMMON_10160_PathUpdateDirection,
  D2COMMON_10170_PathSetTargetPos,
  D2COMMON_10190_PATH_SetDistance,
  D2COMMON_10212_PATH_SetMoveFlags,
  D2Common_10142,
  D2Common_10153,
  D2Common_10230,
  D2Common_10434_FaceSubtile,
  MONMODE_BLOCK,
  MONMODE_DEAD,
  MONMODE_DEATH,
  MONMODE_GETHIT,
  MONMODE_KNOCKBACK,
  MONMODE_NEUTRAL,
  MONMODE_RUN,
  MONMODE_SEQUENCE,
  MONMODE_WALK,
  PATHTYPE_KNOCKBACK_CLIENT,
  PATH_AddCollisionFootprintForUnit,
  PATH_GetXPosition,
  PATH_GetYPosition,
  PATH_RecacheRoomIfNeeded,
  PATH_ResetToPreviousType,
  PATH_SetNewDistance,
  PATH_SetStepNum,
  PATH_SetTargetUnit,
  PATH_SetType,
  PATH_SetUnitDeadCollision,
  UNITFLAG_ISASYNC,
  UNITFLAG_ISDEAD,
  UNITS_GetRoom,
  getMonsterPathRecord,
  toSubTileInt,
  u32,
} from '../../common/path/index.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../common/units/monstats2-flags.ts'
import { MONSTATS_TXT_RECORD_COUNT } from '../../common/path/monster-path-data.ts'
import type { NpcCommandPayload113c } from '../../netproto/index.ts'
import {
  NPC_CMD_TO_MODE_113C,
  type NpcDriftStats,
  doesNpcModeMove113c,
  getMonsterDriftThreshold113c,
  monsterClassHasMode113c,
} from './npc-motion-tables.ts'
import type { NpcMotionHostCallbacks, NpcMotionUnit } from './npc-motion-unit.ts'
import type { NpcRoomStore } from './npc-room-store.ts'

export interface NpcCmdHandlerContext {
  readonly roomStore: NpcRoomStore
  callbacks: NpcMotionHostCallbacks
  readonly driftStats: NpcDriftStats
  changeAnimMode0x6FADA6C0(unit: NpcMotionUnit, newMode: number, forceRestart?: boolean): boolean
  updateAnimRateAndVelocity10819(
    unit: NpcMotionUnit,
    precomputedMetrics?: { readonly frameCount: number; readonly animSpeed: number } | undefined,
  ): void
}

export function applyGetHit0x0C(
  ctx: NpcCmdHandlerContext,
  unit: NpcMotionUnit,
  mode: number,
  lifePct: number,
  hitClass?: number,
): void {
  const isDeadOrDying =
    (unit.dwFlags & UNITFLAG_ISDEAD) !== 0 ||
    unit.dwAnimMode === MONMODE_DEATH ||
    unit.dwAnimMode === MONMODE_DEAD
  if (isDeadOrDying && mode !== MONMODE_DEATH && mode !== MONMODE_DEAD) {
    return
  }
  const prevMode = unit.dwAnimMode
  unit.lastAnimRestarted = false
  const maskedLife = lifePct & 0x7f
  if (mode === MONMODE_DEATH || mode === MONMODE_DEAD) {
    unit.lifeByte = 0
  } else if (maskedLife > 0) {
    unit.lifeByte = maskedLife
  }
  unit.hitClass = hitClass !== undefined ? hitClass & 0xff : 0
  if (mode === MONMODE_DEATH || mode === MONMODE_DEAD) {
    unit.dwFlags = u32(unit.dwFlags | UNITFLAG_ISDEAD)
    if (unit.pDynamicPath) {
      D2Common_10153(unit.pDynamicPath)
    }
    PATH_SetUnitDeadCollision(unit, 0)
    ctx.changeAnimMode0x6FADA6C0(unit, mode)
  } else {
    D2COMMON_10212_PATH_SetMoveFlags(unit, 0)
    if (unit.pDynamicPath) {
      PATH_RecacheRoomIfNeeded(unit.pDynamicPath)
    }
    ctx.changeAnimMode0x6FADA6C0(unit, mode, true)
  }
  const restarted = unit.lastAnimRestarted
  unit.lastAnimRestarted = false
  ctx.callbacks.onUnitUpdated?.(unit, prevMode, restarted)
}

export function runDriftCheck0x6FADA1B0(ctx: NpcCmdHandlerContext, unit: NpcMotionUnit, x: number, y: number, flag: 0 | 1 | 2 = 0): boolean {
  const sx = x & 0xffff
  const sy = y & 0xffff
  if (sx === 0 || sy === 0) return false
  if ((unit.dwFlags & UNITFLAG_ISDEAD) !== 0) return false
  if (unit.dwAnimMode === MONMODE_DEATH || unit.dwAnimMode === MONMODE_DEAD) return false
  const path = unit.pDynamicPath
  if (!path) return false

  unit.lastServerX = sx
  unit.lastServerY = sy

  const curX = PATH_GetXPosition(path)
  const curY = PATH_GetYPosition(path)
  const errX = Math.abs(sx - curX)
  const errY = Math.abs(sy - curY)
  const maxAxisErr = Math.max(errX, errY)
  const threshold = flag === 1 ? 10 : flag === 2 ? 0 : getMonsterDriftThreshold113c(unit.dwAnimMode)

  ctx.driftStats.checks += 1
  if (maxAxisErr > ctx.driftStats.maxErr) {
    ctx.driftStats.maxErr = maxAxisErr
  }

  let forceOffscreenSnap = false
  if (errX <= threshold && errY <= threshold) {
    const selfPos = ctx.callbacks.getLocalPlayerPos?.()
    if (selfPos && (selfPos.x !== 0 || selfPos.y !== 0)) {
      const px = toSubTileInt(selfPos.x)
      const py = toSubTileInt(selfPos.y)
      const curOff = Math.abs(curX - px) > 32 || Math.abs(curY - py) > 32
      const srvOff = Math.abs(sx - px) > 32 || Math.abs(sy - py) > 32
      if (curOff && srvOff) {
        forceOffscreenSnap = true
      }
    }
    if (!forceOffscreenSnap) {
      return false
    }
  }

  ctx.roomStore.refreshSyntheticObstacles()
  const destRoom = ctx.roomStore.findOrCreateRoomAt(sx, sy, UNITS_GetRoom(unit))
  if (!destRoom) {
    return false
  }

  D2Common_10230(path, unit, destRoom, sx, sy)
  ctx.driftStats.snaps += 1
  ctx.driftStats.lastSnap = {
    unitId: unit.dwUnitId,
    classId: unit.dwClassId,
    modeBefore: unit.dwAnimMode,
    threshold,
    fromX: curX,
    fromY: curY,
    toX: sx,
    toY: sy,
    errX,
    errY,
  }
  return true
}

export function applyNpcCommand(ctx: NpcCmdHandlerContext, unit: NpcMotionUnit, npc: NpcCommandPayload113c): void {
  const prevMode = unit.dwAnimMode
  unit.lastAnimRestarted = false
  ctx.roomStore.refreshSyntheticObstacles()

  if (npc.driftCheckAt !== null && npc.driftCheckAt !== undefined) {
    runDriftCheck0x6FADA1B0(ctx, unit, npc.driftCheckAt.x, npc.driftCheckAt.y)
  }

  // D2Client.dll 0x6fb5f309..0x6fb5f320 (S2C 0x6D NPCStop):
  // increment stat 0x148 (328, pierce_idx) before calling 0x6fada750(cmd=7).
  if (npc.opcode === 0x6d) {
    unit.stat148 = (unit.stat148 + 1) | 0
  }

  executeCmd0x6FAFDC70(ctx, unit, npc.cmd, npc.s)
  const restarted = unit.lastAnimRestarted
  unit.lastAnimRestarted = false
  ctx.callbacks.onUnitUpdated?.(unit, prevMode, restarted)
}

/**
 * `0x6FAFDC70(unit, cmd, s)`:
 * Dispatches `cmd` (`0x00..0x1D`) using the 7-dword parameter block `s = [s0, s1, s2, s3, s4, s5, s6]`.
 */
export function executeCmd0x6FAFDC70(
  ctx: NpcCmdHandlerContext,
  unit: NpcMotionUnit,
  cmd: number,
  s: readonly [number, number, number, number, number, number, number | null] | null,
): void {
  if (cmd < 0 || cmd > 0x1d) return
  const path = unit.pDynamicPath
  if (!path) return

  const s0 = s ? s[0] | 0 : 0
  const s1 = s ? s[1] | 0 : 0
  const s2 = s ? s[2] | 0 : 0
  const s3 = s ? s[3] | 0 : 0
  const s4 = s ? s[4] | 0 : 0
  const s5 = s ? s[5] | 0 : 0
  const s6 = s && s[6] !== null ? s[6] | 0 : 0

  // Prologue (0x6FAFDD0E..0x6FAFDD55): runs when s != null and cmd not in {0x13, 0x15, 0x16}.
  let applyVel = false
  if (s !== null && cmd !== 0x13 && cmd !== 0x15 && cmd !== 0x16) {
    applyVel = true
    if (s3 > 0) {
      PATH_SetType(path, s3)
    }
    if (cmd === 0x14) {
      PATH_SetNewDistance(path, s5)
      PATH_SetStepNum(path, s2)
    }
  }

  // 0x6FAFDC78: exiting MONMODE_KNOCKBACK (13) on a new command snaps to subtile center & resets path type.
  if (unit.dwAnimMode === MONMODE_KNOCKBACK && cmd !== 0x13 && cmd !== 0x14) {
    const snapX = PATH_GetXPosition(path)
    const snapY = PATH_GetYPosition(path)
    const snapRoom = ctx.roomStore.findOrCreateRoomAt(snapX, snapY, path.pRoom)
    if (snapRoom) {
      D2Common_10230(path, unit, snapRoom, snapX, snapY)
    }
    PATH_ResetToPreviousType(path)
  }

  // MonUMod ev0 (mode exit) before entering new mode (0x6FAD12F0)
  if (cmd !== 0x13) {
    ctx.callbacks.onMonUniqueEvent?.(unit, 0)
  }

  // Living footprint refresh (#11011 = PATH_AddCollisionFootprintForOptionalUnit); preserves
  // Wraith dwCollisionPattern = 5 instead of overwriting it to 1 via #10704 (D2Common_10214).
  const isDeadOrDying =
    (unit.dwFlags & UNITFLAG_ISDEAD) !== 0 ||
    unit.dwAnimMode === MONMODE_DEATH ||
    unit.dwAnimMode === MONMODE_DEAD
  if (isDeadOrDying && cmd !== 0x08 && cmd !== 0x09) {
    return
  }
  if (!isDeadOrDying) {
    PATH_AddCollisionFootprintForUnit(unit)
  }

  const rec =
    unit.dwClassId >= 0 && unit.dwClassId < MONSTATS_TXT_RECORD_COUNT
      ? getMonsterPathRecord(unit.dwClassId)
      : undefined
  const baseId = rec?.baseId ?? unit.dwClassId

  // Town NPC fixed-direction overrides on cmd 0x0D / 0x0F (0x6FAFDF43..0x6FAFDFC6):
  // baseId 154->0x38, 155->0x34, 178->0x04, classId 405 cmd 0x0D->0x34 / 0x0F->0x30.
  const mappedMode = NPC_CMD_TO_MODE_113C[cmd]!
  if (cmd === 0x0d || cmd === 0x0f) {
    if (baseId === 154) D2COMMON_10160_PathUpdateDirection(path, 0x38)
    else if (baseId === 155) D2COMMON_10160_PathUpdateDirection(path, 0x34)
    else if (baseId === 178) D2COMMON_10160_PathUpdateDirection(path, 0x04)
    else if (unit.dwClassId === 405) {
      D2COMMON_10160_PathUpdateDirection(path, cmd === 0x0d ? 0x34 : 0x30)
    }
  }

  switch (cmd) {
    // cmd 1 (WL to x,y) / cmd 0x17 (RN to x,y) — 0x6FAFDDF2
    case 0x01:
    case 0x17: {
      D2COMMON_10212_PATH_SetMoveFlags(unit, 1)
      if ((unit.npcInteractFlags & 1) !== 0) {
        goNeutralAndStop0x6FAFEB6C(ctx, unit)
        break
      }
      if (!pathToCoords0x6FADA040(ctx, unit, s0, s1)) {
        const currX = PATH_GetXPosition(path)
        const currY = PATH_GetYPosition(path)
        if (
          (s0 !== 0 || s1 !== 0) &&
          ((currX === 0 && currY === 0) ||
            Math.abs(currX - s0) > 25 ||
            Math.abs(currY - s1) > 25)
        ) {
          runDriftCheck0x6FADA1B0(ctx, unit, s0, s1)
        }
        goNeutral0x6FAFDC30(ctx, unit)
        break
      }
      ctx.changeAnimMode0x6FADA6C0(unit, cmd === 0x01 ? MONMODE_WALK : MONMODE_RUN)
      break
    }

    // cmd 0 (WL to target unit) / cmd 0x18 (RN to target unit) — 0x6FAFDE52
    case 0x00:
    case 0x18: {
      D2COMMON_10212_PATH_SetMoveFlags(unit, 1)
      unit.targetUnitType = s0
      unit.targetUnitId = s1 >>> 0
      if ((unit.npcInteractFlags & 1) !== 0) {
        goNeutralAndStop0x6FAFEB6C(ctx, unit)
        break
      }
      if (!pathToTargetUnit0x6FADA070(ctx, unit, s0, s1 >>> 0)) {
        goNeutral0x6FAFDC30(ctx, unit)
        break
      }
      ctx.changeAnimMode0x6FADA6C0(unit, cmd === 0x00 ? MONMODE_WALK : MONMODE_RUN)
      break
    }

    // cmd 7 (NU / NPCStop) — 0x6FAFE8E6
    case 0x07: {
      D2COMMON_10212_PATH_SetMoveFlags(unit, 0)
      if (s2 !== 0) {
        unit.lifeByte = Math.min(128, s2 & 0xff)
      }
      runDriftCheck0x6FADA1B0(ctx, unit, s0, s1)
      const dx = Math.abs(PATH_GetXPosition(path) - s0)
      const dy = Math.abs(PATH_GetYPosition(path) - s1)
      if (dx <= 1 && dy <= 1) {
        goNeutralAndStop0x6FAFEB6C(ctx, unit)
        break
      }
      if ((unit.npcInteractFlags & 1) !== 0) {
        goNeutralAndStop0x6FAFEB6C(ctx, unit)
        break
      }
      if (
        !pathToCoords0x6FADA040(ctx, unit, s0, s1) ||
        unit.states.has(0x8f) ||
        !monsterClassHasMode113c(unit.dwClassId, MONMODE_WALK)
      ) {
        goNeutralAndStop0x6FAFEB6C(ctx, unit)
        break
      }
      ctx.changeAnimMode0x6FADA6C0(unit, MONMODE_WALK)
      break
    }

    // cmd 8 (DT / death) — 0x6FAFE298: ignores s0/s1 completely; dies in place!
    case 0x08: {
      unit.hitClass = s6 & 0xff
      unit.lifeByte = 0
      unit.dwFlags = u32(unit.dwFlags | UNITFLAG_ISDEAD)
      D2Common_10153(path)
      if (!hasMonStats2Flag(unit.dwClassId, MONSTATS2_FLAGINDEX.DEADCOL)) {
        PATH_SetUnitDeadCollision(unit, 0)
      }
      ctx.changeAnimMode0x6FADA6C0(unit, MONMODE_DEATH)
      if (rec?.splEndDeath === 1) {
        ctx.callbacks.onSplEndDeathSplit?.(unit)
      }
      break
    }

    // cmd 9 (DD / corpse) — 0x6FAFE79C: ignores s0/s1 completely; corpse in place!
    case 0x09: {
      unit.lifeByte = 0
      unit.dwFlags = u32(unit.dwFlags | UNITFLAG_ISDEAD)
      D2Common_10153(path)
      if (!hasMonStats2Flag(unit.dwClassId, MONSTATS2_FLAGINDEX.DEADCOL)) {
        PATH_SetUnitDeadCollision(unit, 0)
      }
      // Coldworm the Burrower (baseId 284) stays in MONMODE_SEQUENCE (14) on DD (0x6FAFE79C).
      ctx.changeAnimMode0x6FADA6C0(unit, baseId === 284 ? MONMODE_SEQUENCE : MONMODE_DEAD)
      break
    }

    // cmd 6 (GH / get-hit) — 0x6FAFE095: ignores s0/s1; reads s2 (bit 7 -> monsterData17 bit 0 via 0x6FACFCA0, low 7 -> life) and s6 (hitClass)
    case 0x06: {
      unit.monsterData17Updated = true
      if ((s2 & 0x80) !== 0) {
        unit.monsterData17 = (unit.monsterData17 | 0x01) & 0xff
      } else {
        unit.monsterData17 = (unit.monsterData17 & 0xfe) & 0xff
      }
      let life = s2 & 0x7f
      if (life > 0) {
        if (life > 1) life = (life + 1) | 0
        unit.lifeByte = life
      }
      unit.hitClass = s6 & 0xff
      D2COMMON_10212_PATH_SetMoveFlags(unit, 0)
      PATH_RecacheRoomIfNeeded(path)
      ctx.changeAnimMode0x6FADA6C0(unit, MONMODE_GETHIT, true)
      ctx.callbacks.onMonUniqueEvent?.(unit, 3)
      break
    }

    // Target-unit attack/skill group: 5 (SC), 0xA (A1), 0xD (S1), 0xF (S2), 0x10 (A2), 0x1B (S3), 0x1D (S4) — 0x6FAFDED6
    case 0x05:
    case 0x0a:
    case 0x0d:
    case 0x0f:
    case 0x10:
    case 0x1b:
    case 0x1d: {
      D2COMMON_10212_PATH_SetMoveFlags(unit, 0)
      unit.targetUnitType = s0
      unit.targetUnitId = s1 >>> 0
      const target = ctx.callbacks.resolveTargetUnit?.(s0, s1 >>> 0) ?? null
      // D2Client.dll 0x6FAFDF02 -> 0x6FB56040 -> D2Common.#11129: always bind pDynamicPath.pTargetUnit
      // for targeted attacks even when the attack mode does not move.
      PATH_SetTargetUnit(path, target)
      if (target) {
        const tx = target.pDynamicPath
          ? PATH_GetXPosition(target.pDynamicPath)
          : target.pStaticPath
            ? target.pStaticPath.x
            : 0
        const ty = target.pDynamicPath
          ? PATH_GetYPosition(target.pDynamicPath)
          : target.pStaticPath
            ? target.pStaticPath.y
            : 0
        if ((tx !== 0 || ty !== 0) && (tx !== PATH_GetXPosition(path) || ty !== PATH_GetYPosition(path))) {
          D2Common_10434_FaceSubtile(unit, tx, ty)
        }
      }
      if (cmd === 0x0a && baseId === 304) {
        // D2Client.dll 0x6FAFE000: baseId 304 cmd 0x0A attaches overlay 0xA9 (169).
        ctx.callbacks.onMonsterAttachOverlay?.(unit, 0xa9)
      }
      ctx.changeAnimMode0x6FADA6C0(unit, mappedMode, true)
      if (doesNpcModeMove113c(unit.dwClassId, unit.dwAnimMode)) {
        pathToTargetUnit0x6FADA070(ctx, unit, s0, s1 >>> 0)
      } else {
        D2Common_10153(path)
      }
      break
    }

    // XY attack/skill group: 4 (SC), 0xB (A1), 0xC (S1), 0xE (S2), 0x11 (A2), 0x1A (S3), 0x1C (S4) — 0x6FAFE006
    // Note: cmd 0x19 routes to default neutral fallback (0x6FAFEBE4[0x19] = 13).
    case 0x04:
    case 0x0b:
    case 0x0c:
    case 0x0e:
    case 0x11:
    case 0x1a:
    case 0x1c: {
      D2COMMON_10212_PATH_SetMoveFlags(unit, 0)
      if (
        (s0 !== 0 || s1 !== 0) &&
        (s0 !== PATH_GetXPosition(path) || s1 !== PATH_GetYPosition(path))
      ) {
        D2Common_10434_FaceSubtile(unit, s0, s1)
      }
      ctx.changeAnimMode0x6FADA6C0(unit, mappedMode, true)
      if (doesNpcModeMove113c(unit.dwClassId, unit.dwAnimMode)) {
        pathToCoords0x6FADA040(ctx, unit, s0, s1)
      } else {
        D2Common_10153(path)
      }
      break
    }

    // cmd 0x12 (BL / block) — 0x6FAFE253
    case 0x12: {
      D2COMMON_10212_PATH_SetMoveFlags(unit, 0)
      unit.targetUnitType = s0
      unit.targetUnitId = s1 >>> 0
      const blockTarget = ctx.callbacks.resolveTargetUnit?.(s0, s1 >>> 0) ?? null
      // D2Client.dll 0x6FAFE279 -> 0x6FB56040 -> D2Common.#11129: bind pDynamicPath.pTargetUnit on block.
      PATH_SetTargetUnit(path, blockTarget)
      if (blockTarget) {
        const btx = blockTarget.pDynamicPath
          ? PATH_GetXPosition(blockTarget.pDynamicPath)
          : blockTarget.pStaticPath?.x ?? 0
        const bty = blockTarget.pDynamicPath
          ? PATH_GetYPosition(blockTarget.pDynamicPath)
          : blockTarget.pStaticPath?.y ?? 0
        if (btx !== 0 || bty !== 0) {
          D2Common_10434_FaceSubtile(unit, btx, bty)
        }
      }
      D2Common_10153(path)
      ctx.changeAnimMode0x6FADA6C0(unit, MONMODE_BLOCK, true)
      break
    }

    // cmd 0x13 (non-FHR hit notification without mode change) — D2Client.dll 0x6FAFE14D..0x6FAFE1D3
    // Reads rawLife from s[1] ([ebx+0x4]) and hitClass from s[0] ([ebx]).
    case 0x13: {
      unit.monsterData17Updated = true
      if ((s1 & 0x80) !== 0) {
        unit.monsterData17 = (unit.monsterData17 | 0x01) & 0xff
      } else {
        unit.monsterData17 = (unit.monsterData17 & 0xfe) & 0xff
      }
      let life = s1 & 0x7f
      if (life > 1) life = (life + 1) | 0
      if (life > 0) {
        unit.lifeByte = life
      }
      unit.hitClass = s0 & 0xff
      ctx.callbacks.onMonUniqueEvent?.(unit, 3)
      break
    }

    // cmd 0x14 (KB / knockback path) — 0x6FAFE1D8..0x6FAFE1F6: unmasked s[5] (no 128 cap) -> SetUnitStat(6, s[5] << 8)
    case 0x14: {
      const life = s5 & 0xff
      if (life > 0) {
        unit.lifeByte = life
      }
      unit.hitClass = s6 & 0xff
      D2COMMON_10212_PATH_SetMoveFlags(unit, 0)
      PATH_RecacheRoomIfNeeded(path)
      PATH_SetType(path, PATHTYPE_KNOCKBACK_CLIENT)
      D2COMMON_10190_PATH_SetDistance(path, s2)
      D2COMMON_10170_PathSetTargetPos(path, s0, s1)
      D2Common_10142(path, unit, 0)
      ctx.changeAnimMode0x6FADA6C0(unit, MONMODE_KNOCKBACK, true)
      break
    }

    // cmd 0x15 / 0x16 (skill/SQ) — 0x6FAFEA16 / 0x6FAFEA9F
    case 0x15:
    case 0x16: {
      D2COMMON_10212_PATH_SetMoveFlags(unit, 0)
      // D2Client.dll 0x6FACFC40 (MonUMod 26 teleport -> skill 0xB8 bound to mode 4):
      // consume granted monsterSkills entry when s2 identifies a granted skill ID.
      const grantedSkill = unit.monsterSkills?.get(s2)
      const targetMode =
        grantedSkill !== undefined && monsterClassHasMode113c(unit.dwClassId, grantedSkill.mode)
          ? grantedSkill.mode
          : s2 >= 4 && s2 <= 14 && monsterClassHasMode113c(unit.dwClassId, s2)
            ? s2
            : MONMODE_SEQUENCE
      if (grantedSkill !== undefined) {
        unit.lastSkillId = s2
      }
      if (!doesNpcModeMove113c(unit.dwClassId, targetMode)) {
        D2Common_10153(path)
      }
      ctx.changeAnimMode0x6FADA6C0(unit, targetMode, true)
      break
    }

    case 0x19:
    default:
      // 0x6FAFEBE4[0x19] = 13: default neutral fallback
      goNeutralAndStop0x6FAFEB6C(ctx, unit)
      break
  }

  // MonUMod ev1 (mode enter, e.g. umod 22 Coldworm mode 14 / bosses mode 0)
  if (cmd !== 0x13) {
    ctx.callbacks.onMonUniqueEvent?.(unit, 1)
  }

  // Tail npcInteractFlags & 1 guard (0x6FAFEB10): interacting town NPCs cannot keep moving.
  if ((unit.npcInteractFlags & 1) !== 0 && (unit.dwAnimMode === MONMODE_WALK || unit.dwAnimMode === MONMODE_RUN)) {
    goNeutralAndStop0x6FAFEB6C(ctx, unit)
  }

  // Velocity tail (0x6FAFEB18): when applyVel && s4 != 0, update stat67 and call #10819
  if (applyVel && s4 !== 0) {
    if (unit.stat67 !== s4) {
      unit.stat67 = s4 | 0
    }
    ctx.updateAnimRateAndVelocity10819(unit)
  }
}

/**
 * `0x6FADA040`: `PATH_SetTargetPos(pPath, x, y)` + `#10334` (`D2Common_10142(pPath, unit, isAsync)`).
 */
function pathToCoords0x6FADA040(ctx: NpcCmdHandlerContext, unit: NpcMotionUnit, targetX: number, targetY: number): boolean {
  const path = unit.pDynamicPath
  if (!path) return false
  const currRoom = ctx.roomStore.findOrCreateRoomAt(
    PATH_GetXPosition(path),
    PATH_GetYPosition(path),
    path.pRoom,
  )
  if (!path.pRoom) {
    path.pRoom = currRoom
  }
  ctx.roomStore.findOrCreateRoomAt(targetX, targetY, path.pRoom)
  D2COMMON_10170_PathSetTargetPos(path, targetX, targetY)
  const isAsync = (unit.dwFlags & UNITFLAG_ISASYNC) !== 0 ? 1 : 0
  return D2Common_10142(path, unit, isAsync) !== 0
}

/**
 * `0x6FADA070`: resolve `(targetType, targetId)` in client unit table, `PATH_SetTargetUnit(pPath, target)`,
 * and if found run `D2Common_10142(pPath, unit, 0)`.
 */
function pathToTargetUnit0x6FADA070(ctx: NpcCmdHandlerContext, unit: NpcMotionUnit, targetType: number, targetId: number): boolean {
  const path = unit.pDynamicPath
  if (!path) return false
  const currRoom = ctx.roomStore.findOrCreateRoomAt(
    PATH_GetXPosition(path),
    PATH_GetYPosition(path),
    path.pRoom,
  )
  if (!path.pRoom) {
    path.pRoom = currRoom
  }
  const target = ctx.callbacks.resolveTargetUnit?.(targetType, targetId) ?? null
  PATH_SetTargetUnit(path, target)
  if (!target) return false
  const tx = target.pDynamicPath
    ? PATH_GetXPosition(target.pDynamicPath)
    : target.pStaticPath
      ? target.pStaticPath.x
      : 0
  const ty = target.pDynamicPath
    ? PATH_GetYPosition(target.pDynamicPath)
    : target.pStaticPath
      ? target.pStaticPath.y
      : 0
  ctx.roomStore.findOrCreateRoomAt(tx, ty, path.pRoom)
  return D2Common_10142(path, unit, 0) !== 0
}

function goNeutral0x6FAFDC30(ctx: NpcCmdHandlerContext, unit: NpcMotionUnit): void {
  D2COMMON_10212_PATH_SetMoveFlags(unit, 0)
  if (unit.pDynamicPath) {
    D2Common_10153(unit.pDynamicPath)
  }
  ctx.changeAnimMode0x6FADA6C0(unit, MONMODE_NEUTRAL)
}

function goNeutralAndStop0x6FAFEB6C(ctx: NpcCmdHandlerContext, unit: NpcMotionUnit): void {
  if (unit.pDynamicPath) {
    D2Common_10153(unit.pDynamicPath)
  }
  ctx.changeAnimMode0x6FADA6C0(unit, MONMODE_NEUTRAL)
}
