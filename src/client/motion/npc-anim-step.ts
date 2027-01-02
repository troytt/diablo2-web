/**
 * Mode-change, animation-rate/velocity, per-tick stepping, and mode-end helpers
 * for {@link NpcMotion} (`0x6FADA6C0`, `#10819`, `0x6FAFF4A0`, `0x6FAFEE40`, `0x6FAFDA60`).
 */
import { shouldFreezeMonsterSequenceAtEnd113c } from '../../common/units/monai-113c.ts'
import {
  D2COMMON_10193_PATH_AdjustDirection,
  D2COMMON_10212_PATH_SetMoveFlags,
  D2Common_10213,
  D2Common_10226,
  D2Common_10230,
  D2Common_10434_FaceSubtile,
  MONMODE_ATTACK1,
  MONMODE_ATTACK2,
  MONMODE_BLOCK,
  MONMODE_CAST,
  MONMODE_DEAD,
  MONMODE_DEATH,
  MONMODE_GETHIT,
  MONMODE_KNOCKBACK,
  MONMODE_NEUTRAL,
  MONMODE_RUN,
  MONMODE_SEQUENCE,
  MONMODE_SKILL1,
  MONMODE_SKILL2,
  MONMODE_SKILL3,
  MONMODE_SKILL4,
  MONMODE_WALK,
  MONSTATSFLAGINDEX_INTERACT,
  PATH_GetTargetTypeAndGUID,
  PATH_GetTargetUnit,
  PATH_GetXPosition,
  PATH_GetYPosition,
  PATH_ResetToPreviousType,
  PATH_SetTargetUnit,
  PATH_SetVelocity,
  UNITFLAGEX_UNK_PATH_RELATED,
  UNITFLAG_DOUPDATE,
  UNITFLAG_ISASYNC,
  UNITFLAG_ISDEAD,
  getMonsterPathRecord,
  u32,
} from '../../common/path/index.ts'
import { MONSTATS_TXT_RECORD_COUNT } from '../../common/path/monster-path-data.ts'
import {
  type NpcModeStepEntry,
  clampAnimSpeed,
  computeAnimStatBonus113c,
  selectNpcModeStepEntry113c,
} from './npc-motion-tables.ts'
import type { NpcMotionHostCallbacks, NpcMotionUnit } from './npc-motion-unit.ts'
import type { NpcRoomStore } from './npc-room-store.ts'

export interface NpcAnimStepContext {
  readonly roomStore: NpcRoomStore
  callbacks: NpcMotionHostCallbacks
  executeCmd0x6FAFDC70(
    unit: NpcMotionUnit,
    cmd: number,
    s: readonly [number, number, number, number, number, number, number | null] | null,
  ): void
}

/**
 * `0x6FADA6C0` -> `#11090` (`UNITS_ChangeAnimMode`, `0x6FD83920`):
 * - If `unit.dwAnimMode === newMode`, returns `false` without resetting the animation frame!
 * - Otherwise sets `dwAnimMode = newMode`, sets `UNITFLAG_DOUPDATE`, and calls `#10595` (`initAnimStartFrame10595`).
 */
export function changeAnimMode0x6FADA6C0(ctx: NpcAnimStepContext, unit: NpcMotionUnit, newMode: number, forceRestart = false): boolean {
  if (newMode < 0 || newMode >= 16) return false
  // D2Client.dll 0x6FADA6C0 -> D2Common.#11090(unit, mode) verbatim (no A2/SC -> A1 remap).
  unit.dwFlags = u32(unit.dwFlags & ~0x40)
  if (unit.dwAnimMode === newMode) {
    if (forceRestart) {
      unit.dwFlags = u32(unit.dwFlags | UNITFLAG_DOUPDATE)
      initAnimStartFrame10595(ctx, unit)
      return true
    }
    if (newMode !== MONMODE_NEUTRAL) {
      unit.dwFlags = u32(unit.dwFlags | UNITFLAG_DOUPDATE)
    }
    return false
  }
  unit.dwFlags = u32(unit.dwFlags | UNITFLAG_DOUPDATE)
  unit.dwAnimMode = newMode
  initAnimStartFrame10595(ctx, unit)
  return true
}

/**
 * `#10595` (`UNITS_SetAnimStartFrame`, `0x6FD835F0`):
 * Resets `wActionFrame = 0`, `wFrame = 0`, queries `frameCount` for `(dwClassId, dwAnimMode)`,
 * and runs `#10819` (`updateAnimRateAndVelocity10819`).
 */
export function initAnimStartFrame10595(ctx: NpcAnimStepContext, unit: NpcMotionUnit): void {
  unit.lastAnimRestarted = true
  unit.wActionFrame = 0
  unit.wSeqSpeed = 0x100
  unit.wFrame = 0
  const metrics = ctx.callbacks.getAnimMetrics?.(unit.dwClassId, unit.dwAnimMode, unit.dwUnitId)
  const frames = metrics && metrics.frameCount > 0 ? metrics.frameCount : 8
  unit.wFrameCount = frames << 8
  updateAnimRateAndVelocity10819(ctx, unit, metrics)
}

/**
 * `#10819` (`UNITS_UpdateAnimRateAndVelocity`, `D2Common.dll` `0x6FD83110`):
 * Computes `wAnimSpeed` (`unit+0x4C`) and (for `KB`, `WL`, `RN` only) updates `DynamicPath` velocity:
 * 1. `SC(7)`: `animSpeed = idiv(baseSpeed * min(175, 100 + FCR'), 100)`; path velocity unchanged.
 * 2. `BL(6)`: `animSpeed = max(1, idiv(baseSpeed * (50 + FBR'), 100))`; path velocity unchanged.
 * 3. `GH(3)`: `animSpeed = max(0, idiv(baseSpeed * (50 + FHR'), 100))`; path velocity unchanged.
 * 4. `KB(13)`: `animSpeed = clamp(MonStats.WalkAnimSpeed, 0, 0x7FFF)`; `PATH_SetVelocity(pPath, 0x1000)` (`4096`).
 * 5. `WL(2)` / `RN(15)`:
 *    - `FRW' = computeAnimStatBonus113c(150, unit.stat96)`
 *    - `pct = max(25, unit.stat67 + FRW')`
 *    - `baseVel = MonStats.Velocity << 8` (WALK velocity for every mode per `0x6FD80D50`!)
 *    - `pathVel = idiv(pct * baseVel, 100)` -> `PATH_SetVelocity(pPath, pathVel)`
 *    - `baseAnim = (mode === RN ? MonStats.RunAnimSpeed : MonStats.WalkAnimSpeed)`
 *    - `animSpeed = clamp(idiv(pct * baseAnim, 100), 0, 0x7FFF)`
 * 6. `A1(4)` / `A2(5)`: `animSpeed = idiv(baseSpeed * clamp(stat68 + FAR', 15, 175), 100)`; path velocity unchanged.
 * 7. `DT(0)` / `DD(12)`: `animSpeed = baseSpeed`; path velocity unchanged.
 * 8. Default (`NU`, `S1..S4`, `SQ`): `animSpeed = idiv(baseSpeed * clamp(stat69, 15, 175), 100)`; path velocity unchanged.
 */
export function updateAnimRateAndVelocity10819(
  ctx: NpcAnimStepContext,
  unit: NpcMotionUnit,
  precomputedMetrics?: { readonly frameCount: number; readonly animSpeed: number } | undefined,
): void {
  const mode = unit.dwAnimMode
  const rec =
    unit.dwClassId >= 0 && unit.dwClassId < MONSTATS_TXT_RECORD_COUNT
      ? getMonsterPathRecord(unit.dwClassId)
      : null
  const metrics =
    precomputedMetrics !== undefined
      ? precomputedMetrics
      : ctx.callbacks.getAnimMetrics?.(unit.dwClassId, mode, unit.dwUnitId)
  const defaultBaseSpeed = metrics && metrics.animSpeed > 0 ? metrics.animSpeed : 256

  if (mode === MONMODE_CAST) {
    const fcr = computeAnimStatBonus113c(120, unit.stat105)
    const pct = Math.min(175, 100 + fcr)
    unit.wAnimSpeed = clampAnimSpeed(Math.trunc((defaultBaseSpeed * pct) / 100))
    return
  }
  if (mode === MONMODE_BLOCK) {
    const fbr = computeAnimStatBonus113c(120, unit.stat102)
    const speed = Math.trunc((defaultBaseSpeed * (50 + fbr)) / 100)
    unit.wAnimSpeed = clampAnimSpeed(Math.max(1, speed))
    return
  }
  if (mode === MONMODE_GETHIT) {
    const fhr = computeAnimStatBonus113c(120, unit.stat99)
    const speed = Math.trunc((defaultBaseSpeed * (50 + fhr)) / 100)
    unit.wAnimSpeed = speed <= 0 ? 0 : clampAnimSpeed(speed)
    return
  }
  if (mode === MONMODE_KNOCKBACK) {
    const walkAnim = rec ? rec.walkAnimSpeed : defaultBaseSpeed
    unit.wAnimSpeed = clampAnimSpeed(walkAnim)
    PATH_SetVelocity(unit.pDynamicPath, 0x1000, 'npc-motion.ts', 0x6fd8330c)
    return
  }
  const isMoveInAnimMode =
    mode !== MONMODE_DEATH &&
    mode !== MONMODE_DEAD &&
    rec !== null &&
    (rec.moveInAnimFlags & (1 << mode)) !== 0
  if (mode === MONMODE_WALK || mode === MONMODE_RUN || isMoveInAnimMode) {
    const frw = computeAnimStatBonus113c(150, unit.stat96)
    const pct = Math.max(25, (unit.stat67 | 0) + frw)
    const walkVel = rec ? rec.velocity : 6
    const baseVel = walkVel << 8
    const pathVel = Math.trunc(Math.imul(pct, baseVel) / 100) | 0
    PATH_SetVelocity(unit.pDynamicPath, pathVel, 'npc-motion.ts', 0x6fd833cf)
    const baseAnim = rec
      ? mode === MONMODE_RUN
        ? rec.runAnimSpeed
        : mode === MONMODE_WALK
          ? rec.walkAnimSpeed
          : defaultBaseSpeed
      : defaultBaseSpeed
    unit.wAnimSpeed = clampAnimSpeed(Math.trunc(Math.imul(pct, baseAnim) / 100))
    return
  }
  if (mode === MONMODE_ATTACK1 || mode === MONMODE_ATTACK2) {
    const far = computeAnimStatBonus113c(120, unit.stat93)
    const pct = Math.max(15, Math.min(175, (unit.stat68 | 0) + far))
    unit.wAnimSpeed = clampAnimSpeed(Math.trunc((defaultBaseSpeed * pct) / 100))
    return
  }
  if (mode === MONMODE_DEATH || mode === MONMODE_DEAD) {
    unit.wAnimSpeed = clampAnimSpeed(defaultBaseSpeed)
    return
  }
  const pct = Math.max(15, Math.min(175, unit.stat69 | 0))
  unit.wAnimSpeed = clampAnimSpeed(Math.trunc((defaultBaseSpeed * pct) / 100))
}

/**
 * `0x6FAFF4A0(unit)`: advances one monster by one 40 ms tick.
 */
export function stepMonster0x6FAFF4A0(ctx: NpcAnimStepContext, unit: NpcMotionUnit): void {
  const prevMode = unit.dwAnimMode
  unit.lastAnimRestarted = false
  if (unit.dwAnimMode < 0 || unit.dwAnimMode >= 16) return
  // D2Client.dll 0x6FAFF4B9..0x6FAFF4CD: STATE_FREEZE (1) skips step ONLY when monster is alive
  // (UNIT_IsDead == 0); dead frozen monsters continue stepping their death animation!
  const isDeadUnit =
    (unit.dwFlags & UNITFLAG_ISDEAD) !== 0 ||
    unit.dwAnimMode === MONMODE_DEATH ||
    unit.dwAnimMode === MONMODE_DEAD
  if (unit.states.has(1) && !isDeadUnit) return

  const entry = selectNpcModeStepEntry113c(unit.dwClassId, unit.dwAnimMode)
  if (!entry) return

  let pathContinued = false
  let pathDone = false
  if (entry.move === 1) {
    pathContinued = stepPath0x6FADA700(ctx, unit)
    pathDone = !pathContinued
  } else if (entry.move === 0) {
    if (unit.dwAnimMode === MONMODE_NEUTRAL && (unit.npcInteractFlags & 1) === 0) {
      if (unit.pDynamicPath) {
        const currRoom = ctx.roomStore.findOrCreateRoomAt(
          PATH_GetXPosition(unit.pDynamicPath),
          PATH_GetYPosition(unit.pDynamicPath),
          unit.pDynamicPath.pRoom,
        )
        if (!unit.pDynamicPath.pRoom) {
          unit.pDynamicPath.pRoom = currRoom
        }
      }
      recheckTargetUnit0x6FADA0B0(ctx, unit)
      // D2Client.dll 0x6FAFF55F: calls D2Common.#10340 without forcing NU -> WL mode switch.
      D2Common_10213(unit)
      // D2Client.dll 0x6FAFF565..0x6FAFF613: idle town-NPC auto-facing toward local player
      // (MonStats interact bit, mode 1, !(flags & 0x200), classId not 537..539, dist < 7, rand(100) < 10).
      if (
        (unit.dwFlags & 0x200) === 0 &&
        (unit.dwClassId < 537 || unit.dwClassId > 539) &&
        unit.dwClassId >= 0 &&
        unit.dwClassId < MONSTATS_TXT_RECORD_COUNT &&
        (getMonsterPathRecord(unit.dwClassId).monStatsFlags & (1 << MONSTATSFLAGINDEX_INTERACT)) !== 0
      ) {
        const selfPos = ctx.callbacks.getLocalPlayerPos?.()
        if (selfPos && unit.pDynamicPath) {
          const dx = Math.trunc(selfPos.x) - PATH_GetXPosition(unit.pDynamicPath)
          const dy = Math.trunc(selfPos.y) - PATH_GetYPosition(unit.pDynamicPath)
          if (dx * dx + dy * dy < 49) {
            const roll100 = ((Math.imul(unit.dwUnitId + unit.wFrame + unit.stat148, 0x6ac690c5) + 666) >>> 0) % 100
            if (roll100 < 10) {
              D2Common_10434_FaceSubtile(unit, Math.trunc(selfPos.x), Math.trunc(selfPos.y))
            }
          }
        }
      }
    }
  }

  // Per-tick MonUMod event-2 dispatch (0x6FAFF653..0x6FAFF658 -> 0x6FAD12F0(unit, 0, 2))
  ctx.callbacks.onMonUniqueEvent?.(unit, 2)

  // 0x6FAFF675..0x6FAFF6BE: evilhut (classId 528 = 0x210) mode-0 death hook spawns client object 478 in mode 2
  // and clears dwFlags & ~1 once.
  if (unit.dwClassId === 528 && unit.dwAnimMode === MONMODE_DEATH && (unit.dwFlags & 1) !== 0) {
    unit.dwFlags = u32(unit.dwFlags & ~1)
    ctx.callbacks.onEvilHutDeathObject?.(unit)
  }

  // Anim advance (0x6FAFEE40)
  const animDone = advanceAnim0x6FAFEE40(ctx, unit, entry, pathContinued)

  // Facing turn step (#10603 = D2COMMON_10193_PATH_AdjustDirection, 0x6FD84D70)
  if (unit.pDynamicPath) {
    D2COMMON_10193_PATH_AdjustDirection(unit.pDynamicPath)
  }

  // Mode-end check (0x6FAFF6E4 -> 0x6FAFDA60)
  let done = false
  if (entry.end === 1) {
    done = pathDone
  } else if (entry.end === 2 || entry.end === 3) {
    done = animDone
  } else if (entry.end === 4) {
    done = pathDone && isAnimAtEnd10426(unit)
  }

  if (done) {
    handleModeEnd0x6FAFDA60(ctx, unit)
  }

  const restarted = unit.lastAnimRestarted
  unit.lastAnimRestarted = false
  ctx.callbacks.onUnitUpdated?.(unit, prevMode, restarted)
}

/**
 * `0x6FADA0B0(unit)`: if `pDynamicPath->pTargetUnit` is set, verifies that `(TargetType, dwTargetId)`
 * still resolves to the same unit in the client unit table; if not, calls `PATH_SetTargetUnit(pPath, null)`.
 */
function recheckTargetUnit0x6FADA0B0(ctx: NpcAnimStepContext, unit: NpcMotionUnit): void {
  const path = unit.pDynamicPath
  if (!path) return
  const currentTarget = PATH_GetTargetUnit(path)
  if (!currentTarget) return
  const { nTargetType, nTargetGUID } = PATH_GetTargetTypeAndGUID(path)
  const resolved = ctx.callbacks.resolveTargetUnit?.(nTargetType, nTargetGUID) ?? null
  if (
    !resolved ||
    (resolved !== currentTarget &&
      (resolved.dwUnitType !== currentTarget.dwUnitType ||
        resolved.dwUnitId !== currentTarget.dwUnitId))
  ) {
    PATH_SetTargetUnit(path, null)
  } else if (resolved) {
    const tx = resolved.pDynamicPath
      ? PATH_GetXPosition(resolved.pDynamicPath)
      : resolved.pStaticPath
        ? resolved.pStaticPath.x
        : 0
    const ty = resolved.pDynamicPath
      ? PATH_GetYPosition(resolved.pDynamicPath)
      : resolved.pStaticPath
        ? resolved.pStaticPath.y
        : 0
    if (tx > 0 || ty > 0) {
      ctx.roomStore.findOrCreateRoomAt(tx, ty, path.pRoom)
    }
  }
}

/**
 * `0x6FADA700(unit)`: runs `0x6FADA0B0(unit)`, checks `STATE_SPIDERLAY (22)` (`0x6FB078F0`),
 * then `#10342` (`D2Common_10226(unit, 0)`).
 * Returns `true` when the path continued (`res !== 0`), `false` when the path finished (`res === 0`).
 */
function stepPath0x6FADA700(ctx: NpcAnimStepContext, unit: NpcMotionUnit): boolean {
  const prevSubX = unit.pDynamicPath ? PATH_GetXPosition(unit.pDynamicPath) : 0
  const prevSubY = unit.pDynamicPath ? PATH_GetYPosition(unit.pDynamicPath) : 0
  if (unit.pDynamicPath) {
    const currRoom = ctx.roomStore.findOrCreateRoomAt(
      prevSubX,
      prevSubY,
      unit.pDynamicPath.pRoom,
    )
    if (!unit.pDynamicPath.pRoom) {
      unit.pDynamicPath.pRoom = currRoom
    }
  }
  recheckTargetUnit0x6FADA0B0(ctx, unit)
  const continued = D2Common_10226(unit, 0) !== 0
  if (unit.states.has(22) && unit.pDynamicPath) {
    const nextSubX = PATH_GetXPosition(unit.pDynamicPath)
    const nextSubY = PATH_GetYPosition(unit.pDynamicPath)
    if (nextSubX !== prevSubX || nextSubY !== prevSubY) {
      ctx.callbacks.onSpiderLayStep?.(unit)
    }
  }
  return continued
}

/**
 * `#10426` (`0x6FD7EF30`): returns true when `wFrame + wAnimSpeed >= wFrameCount` (or `wFrameCount <= 0`).
 */
function isAnimAtEnd10426(unit: NpcMotionUnit): boolean {
  if (unit.dwAnimMode === MONMODE_SEQUENCE && unit.wSeqSpeed === 0) return false
  if (unit.wFrameCount <= 0) return true
  return unit.wFrame + unit.wAnimSpeed >= unit.wFrameCount
}

/**
 * `0x6FAFEE40(unit, entry)`: advances the monster's animation frame according to `entry.anim`:
 * - Pre-step: if `MonStats.nSplEndDeath === 1` (`fetishshaman1..8`) and `mode === DT(0)` and `#10426`,
 *   forces `cmd 9` (`DD`) via `0x6FAFDC70`.
 * - `anim === 0`: loops via `#10853` (`wFrame = (wFrame + wAnimSpeed) % wFrameCount`); returns `false`.
 * - `anim === 1`: advances once; when `#10426` is reached, returns `true` (`animDone`).
 * - `anim === 2`: advances until `wFrame >= wFrameCount`, then clamps to `wFrameCount - 256` and
 *   sets `wAnimSpeed = 0`; **always returns `false`** (so `KB(13)` never auto-ends on the client!).
 * - `anim === 3`: sets `wFrame = 256`, `wAnimSpeed = 0`; returns `false`.
 */
function advanceAnim0x6FAFEE40(
  ctx: NpcAnimStepContext,
  unit: NpcMotionUnit,
  entry: NpcModeStepEntry,
  pathContinued: boolean,
): boolean {
  if (
    unit.dwAnimMode === MONMODE_DEATH &&
    unit.dwClassId >= 0 &&
    unit.dwClassId < MONSTATS_TXT_RECORD_COUNT &&
    getMonsterPathRecord(unit.dwClassId).splEndDeath === 1 &&
    isAnimAtEnd10426(unit)
  ) {
    ctx.executeCmd0x6FAFDC70(unit, 0x09, null)
  }

  // D2Common.dll 0x6FD82460: dwSeqSpeed (+0x3C) == 0 halts sequence frame advancement and
  // dwFrameRemain decrement (set by CltDo[46] 0x6FB06780, CltDo[47] 0x6FB06740, CltDo[52] 0x6FB06700).
  if (unit.dwAnimMode === MONMODE_SEQUENCE && unit.wSeqSpeed === 0) {
    return false
  }

  switch (entry.anim) {
    case 0: {
      unit.wActionFrame = 0
      if (unit.wFrameCount > 0) {
        unit.wFrame += unit.wAnimSpeed
        let wrapped = false
        while (unit.wFrame >= unit.wFrameCount) {
          unit.wFrame -= unit.wFrameCount
          wrapped = true
        }
        if (
          wrapped &&
          (unit.dwAnimMode === MONMODE_NEUTRAL ||
            (pathContinued && (unit.dwAnimMode === MONMODE_WALK || unit.dwAnimMode === MONMODE_RUN)))
        ) {
          unit.dwFlags = u32(unit.dwFlags | UNITFLAG_DOUPDATE)
        }
      }
      return false
    }
    case 1: {
      // D2Client.dll 0x6FAFEEDB..0x6FAFEEF3: check #10426 BEFORE advancing; if not finished,
      // advance wFrame and return false so the final frame displays for a full tick.
      if (isAnimAtEnd10426(unit)) {
        return true
      }
      unit.wActionFrame = 0
      unit.wFrame += unit.wAnimSpeed
      return false
    }
    case 2: {
      if (!isAnimAtEnd10426(unit)) {
        unit.wActionFrame = 0
        unit.wFrame += unit.wAnimSpeed
      } else {
        unit.wFrame = Math.max(0, unit.wFrameCount - 0x100)
        unit.wAnimSpeed = 0
        // D2Client.dll 0x6FAFEF03..0x6FAFEF19: when DT (mode 0) finishes, set dwFlags |= 0x20.
        if (unit.dwAnimMode === MONMODE_DEATH) {
          unit.dwFlags = u32(unit.dwFlags | 0x20)
        }
      }
      return false
    }
    case 3: {
      unit.wFrame = 0x100
      unit.wAnimSpeed = 0
      return false
    }
  }
}

/**
 * `0x6FAFDA60(unit)`: mode-end handler called when `done` is true in `0x6FAFF4A0`.
 * - Checks `MonStats.nSplClientEnd` (`+0x1A7`) jump table `0x6FAFDBF4[mode - 2]` (using `MonStats.nBaseId`).
 * - Default (`0x6FAFDBBA`):
 *   - If `(unit.dwFlags & UNITFLAG_ISASYNC) === 0 && (unit.dwFlagEx & UNITFLAGEX_UNK_PATH_RELATED) !== 0`:
 *     **keeps current mode (`WL` / `RN`) motionless at path end** waiting for the server's next packet!
 *   - Otherwise switches to `MONMODE_NEUTRAL (1)` and calls `#10595`.
 */
export function handleModeEnd0x6FAFDA60(ctx: NpcAnimStepContext, unit: NpcMotionUnit): void {
  const mode = unit.dwAnimMode
  const rec =
    unit.dwClassId >= 0 && unit.dwClassId < MONSTATS_TXT_RECORD_COUNT
      ? getMonsterPathRecord(unit.dwClassId)
      : undefined
  const baseId = rec?.baseId ?? unit.dwClassId

  // D2Client.dll 0x6FAFDAA7..0x6FAFDADE: when KB (mode 13) ends and baseId !== 78 (sandleaper1),
  // snap path to subtile center, clear path flag 0x20, reset path type (#10498), and enter MONMODE_GETHIT (3).
  if (mode === MONMODE_KNOCKBACK && baseId !== 78) {
    if (unit.pDynamicPath) {
      const snapX = PATH_GetXPosition(unit.pDynamicPath)
      const snapY = PATH_GetYPosition(unit.pDynamicPath)
      const snapRoom = ctx.roomStore.findOrCreateRoomAt(snapX, snapY, unit.pDynamicPath.pRoom)
      if (snapRoom) {
        D2Common_10230(unit.pDynamicPath, unit, snapRoom, snapX, snapY)
      }
      D2COMMON_10212_PATH_SetMoveFlags(unit, 0)
      PATH_ResetToPreviousType(unit.pDynamicPath)
      PATH_SetTargetUnit(unit.pDynamicPath, null)
    }
    changeAnimMode0x6FADA6C0(ctx, unit, MONMODE_GETHIT, true)
    return
  }

  // D2Client.dll 0x6FAFDADF..0x6FAFDAEC: clear active path target on mode end.
  if (unit.pDynamicPath) {
    PATH_SetTargetUnit(unit.pDynamicPath, null)
  }

  if (mode === MONMODE_SEQUENCE && shouldFreezeMonsterSequenceAtEnd113c(unit.dwClassId, unit.lastSkillId)) {
    unit.wFrame = Math.max(0, unit.wFrameCount - 0x100)
    return
  }
  if (rec) {
    // D2Client.dll 0x6FAFDAF1 -> 0x6FAB1230(baseId): look up splClientEnd on baseId record.
    const baseRec =
      baseId >= 0 && baseId < MONSTATS_TXT_RECORD_COUNT ? getMonsterPathRecord(baseId) : rec
    if (baseRec.splClientEnd !== 0 || rec.splClientEnd !== 0) {
      if (mode === MONMODE_WALK && (baseId === 231 || baseId === 118)) {
        return // iceglobe / willowisp: keep WL
      }
      if (mode === MONMODE_ATTACK1 && baseId === 497) {
        // 0x6FAFDB94..0x6FAFDBA8: catapult1 mode 4 end detaches attached missile.
        ctx.callbacks.onCatapultMode4End?.(unit)
      }
      if (
        (mode === MONMODE_ATTACK1 || mode === MONMODE_ATTACK2 || mode === MONMODE_SKILL2) &&
        (baseId === 403 || baseId === 404)
      ) {
        changeAnimMode0x6FADA6C0(ctx, unit, MONMODE_SKILL1)
        initAnimStartFrame10595(ctx, unit)
        return
      }
      if (mode === MONMODE_SKILL1) {
        if (baseId === 110) return // vulture: keep S1
        if (baseId === 403 || baseId === 404) {
          changeAnimMode0x6FADA6C0(ctx, unit, MONMODE_SKILL1)
          initAnimStartFrame10595(ctx, unit)
          return
        }
      }
      if (mode === MONMODE_SKILL3 && baseId === 136) {
        changeAnimMode0x6FADA6C0(ctx, unit, MONMODE_SKILL4)
        initAnimStartFrame10595(ctx, unit)
        return
      }
      if (mode === MONMODE_SKILL4 && baseId === 136) {
        return // batdemon: keep S4
      }
      if (mode === MONMODE_DEAD && baseId === 284) {
        return // maggotqueen: keep DD
      }
      if (mode === MONMODE_SEQUENCE && baseId === 247) {
        return // frogdemon: keep SQ
      }
    }
  }

  // Default (0x6FAFDBBA): server-ordered walk/run holds WL/RN at path end when dwFlagEx & 0x2000!
  if ((unit.dwFlags & UNITFLAG_ISASYNC) === 0 && (unit.dwFlagEx & UNITFLAGEX_UNK_PATH_RELATED) !== 0) {
    return
  }
  changeAnimMode0x6FADA6C0(ctx, unit, MONMODE_NEUTRAL)
  initAnimStartFrame10595(ctx, unit)
}
