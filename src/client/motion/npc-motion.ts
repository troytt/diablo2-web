/**
 * Diablo II 1.13c Client-Side Monster/NPC Motion State Machine (`src/client/motion/npc-motion.ts`, Refs #808).
 *
 * Ports the 1.13c `D2Client.dll` (ImageBase `0x6FAB0000`) + `D2Common.dll` (ImageBase `0x6FD50000`)
 * client-side monster movement, drift correction, command dispatch, and per-tick stepping:
 * - Drift check & snap: `0x6FADA1B0` (`#10906` = `D2Common_10230`).
 * - Monster command dispatcher: `0x6FAFDC70` (`cmd` `0x00..0x1D`, table `0x6FB82E68`, velocity tail `0x6FAFEB18`).
 * - Mode change & velocity/anim-rate update: `0x6FADA6C0` -> `#11090` (`0x6FD83920`) -> `#10595` (`0x6FD835F0`)
 *   -> `#10819` (`0x6FD83110` `UNITS_UpdateAnimRateAndVelocity`) + `#10054` (`0x6FD84EE0`).
 * - Per-tick monster step: `0x6FAFF4A0` (`0x6FAFBFF0` entry table `0x6FBA21A8` / alt `0x6FBA2268`,
 *   `0x6FADA700` -> `0x6FADA0B0` -> `#10342` `D2Common_10226`, `NU` resume `#10340` `D2Common_10213`,
 *   anim advance `0x6FAFEE40`, turn step `#10603` `D2COMMON_10193_PATH_AdjustDirection`,
 *   mode-end `0x6FAFDA60` with `dwFlagEx & 0x2000` hold and `SplClientEnd` `0x6FAFDBF4`).
 * - Per-unit packet queue: `0x6FB5C630` enqueue / `0x6FB5BC20` drain (`0x6FADB333`).
 */

import { isSubmergeCapableMonsterHcIdx113c } from '../../common/units/monai-113c.ts'
import {
  type PathRoom,
  D2Common_10153,
  D2Common_10214,
  D2Common_10228,
  D2Common_10229,
  D2Common_10231,
  MONMODE_DEAD,
  MONMODE_DEATH,
  MONMODE_NEUTRAL,
  MONMODE_SEQUENCE,
  PATH_AddCollisionFootprintForUnit,
  PATH_AllocDynamicPath,
  PATH_FreeDynamicPath,
  PATH_RemoveCollisionFootprintForUnit,
  PATH_SetDirection,
  PATH_SetFootprintCollisionMask,
  PATH_SetUnitAliveCollision,
  PATH_SetUnitDeadCollision,
  PATH_SetVelocity,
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
  type NpcAnimStepContext,
  changeAnimMode0x6FADA6C0 as changeAnimModeImpl,
  handleModeEnd0x6FAFDA60 as handleModeEndImpl,
  initAnimStartFrame10595 as initAnimStartFrameImpl,
  stepMonster0x6FAFF4A0 as stepMonsterImpl,
  updateAnimRateAndVelocity10819 as updateAnimRateAndVelocityImpl,
} from './npc-anim-step.ts'
import {
  type NpcCmdHandlerContext,
  applyGetHit0x0C,
  applyNpcCommand,
  executeCmd0x6FAFDC70 as executeCmdImpl,
  runDriftCheck0x6FADA1B0 as runDriftCheckImpl,
} from './npc-cmd-handler.ts'
import type { NpcDriftStats } from './npc-motion-tables.ts'
import { type NpcMotionHostCallbacks, NpcMotionUnit } from './npc-motion-unit.ts'
import { NpcRoomStore } from './npc-room-store.ts'

export { computeAnimStatBonus113c, doesNpcModeMove113c, monsterClassHasMode113c } from './npc-motion-tables.ts'
export { NpcMotionUnit } from './npc-motion-unit.ts'

export class NpcMotion implements NpcCmdHandlerContext, NpcAnimStepContext {
  private readonly units = new Map<number, NpcMotionUnit>()
  /** @internal */ readonly roomStore: NpcRoomStore
  /** @internal */ callbacks: NpcMotionHostCallbacks
  /** @internal */ readonly driftStats: NpcDriftStats = {
    checks: 0,
    snaps: 0,
    maxErr: 0,
    lastSnap: null,
  }

  constructor(callbacks: NpcMotionHostCallbacks = {}) {
    this.callbacks = callbacks
    this.roomStore = new NpcRoomStore(
      callbacks.isSubTileBlocked,
      callbacks.getCollisionRevision,
      () => this.iterActiveUnitPositions(),
    )
  }

  private *iterActiveUnitPositions(): Iterable<{ readonly x: number; readonly y: number }> {
    for (const u of this.units.values()) {
      if (!u.pDynamicPath) continue
      yield { x: u.subtileX, y: u.subtileY }
      if (u.pDynamicPath.dwPathPoints > 0) {
        yield { x: u.pDynamicPath.tFinalTargetCoord.X, y: u.pDynamicPath.tFinalTargetCoord.Y }
      }
    }
  }

  getSyntheticRoomCount(): number {
    return this.roomStore.size
  }

  findOrCreateRoomAt(x: number, y: number, hintRoom: PathRoom | null = null): PathRoom | null {
    return this.roomStore.findOrCreateRoomAt(x, y, hintRoom)
  }

  setCallbacks(callbacks: NpcMotionHostCallbacks): void {
    this.callbacks = callbacks
    this.roomStore.setCollisionFallback(callbacks.isSubTileBlocked, callbacks.getCollisionRevision)
  }

  getDriftStats(): Readonly<NpcDriftStats> {
    return {
      checks: this.driftStats.checks,
      snaps: this.driftStats.snaps,
      maxErr: this.driftStats.maxErr,
      lastSnap: this.driftStats.lastSnap ? { ...this.driftStats.lastSnap } : null,
    }
  }

  getUnit(unitId: number): NpcMotionUnit | undefined {
    return this.units.get(unitId >>> 0)
  }

  getAllUnits(): IterableIterator<NpcMotionUnit> {
    return this.units.values()
  }

  clear(): void {
    for (const u of this.units.values()) {
      D2Common_10228(u)
      if (u.pDynamicPath) {
        PATH_FreeDynamicPath(u.pDynamicPath)
      }
      u.queue.length = 0
    }
    this.units.clear()
    this.roomStore.clear()
  }

  // -------------------------------------------------------------------------
  // Room Management
  // -------------------------------------------------------------------------

  hasExplicitRooms(): boolean {
    return this.roomStore.isExplicit
  }

  findExistingExplicitRoomAt(x: number, y: number): PathRoom | null {
    return this.roomStore.findExistingExplicitRoomAt(x, y)
  }

  getRoomByOrigin(subX: number, subY: number): PathRoom | undefined {
    return this.roomStore.getRoomByOrigin(subX, subY)
  }

  setExplicitRooms(rooms: readonly PathRoom[]): void {
    this.roomStore.setExplicitRooms(rooms)
    for (const u of this.units.values()) {
      if (u.pDynamicPath) {
        const room = this.roomStore.findOrCreateRoomAt(u.subtileX, u.subtileY, null)
        u.pDynamicPath.pRoom = room
        const isDeadOrDying =
          (u.dwFlags & UNITFLAG_ISDEAD) !== 0 ||
          u.dwAnimMode === MONMODE_DEATH ||
          u.dwAnimMode === MONMODE_DEAD
        if (room && !isDeadOrDying) {
          PATH_AddCollisionFootprintForUnit(u)
        }
      }
    }
  }

  upsertRoom(room: PathRoom): void {
    const existing = this.roomStore.getRoomByOrigin(room.subX, room.subY)
    if (
      existing &&
      this.roomStore.isExplicit &&
      existing.subW === room.subW &&
      existing.subH === room.subH &&
      existing.isTown === room.isTown
    ) {
      return
    }
    this.roomStore.upsertRoom(room)
    for (const u of this.units.values()) {
      if (u.pDynamicPath && !u.pDynamicPath.pRoom) {
        const found = this.roomStore.findOrCreateRoomAt(u.subtileX, u.subtileY, room)
        if (found) {
          u.pDynamicPath.pRoom = found
          const isDeadOrDying =
            (u.dwFlags & UNITFLAG_ISDEAD) !== 0 ||
            u.dwAnimMode === MONMODE_DEATH ||
            u.dwAnimMode === MONMODE_DEAD
          if (!isDeadOrDying) {
            PATH_AddCollisionFootprintForUnit(u)
          }
        }
      }
    }
  }

  removeRoomAt(subX: number, subY: number): void {
    this.roomStore.removeRoomAt(subX, subY)
  }

  refreshSyntheticObstacles(force = true): void {
    this.roomStore.refreshSyntheticObstacles(force)
  }

  // -------------------------------------------------------------------------
  // Unit Lifecycle: 0xAC Assign, 0x0A Remove, 0x15 Reassign
  // -------------------------------------------------------------------------

  /**
   * Create or re-assign a monster unit on `0xAC AssignNPC` (`D2Client.dll` `0x6FB5E420` -> `0x6FB57780` -> `0x6FAFD160`).
   * - Allocates `DynamicPath` with `bSetFlag = 1` (`PATH_UNKNOWN_FLAG_0x00010` = `0x10`, client unit).
   * - Sets initial stats `stat68 = 100`, `stat67 = 75`, `stat69 = 100` (`0x6FAFD1FF..0x6FAFD21E`).
   * - Sets initial direction instantaneously (`#10706` `PATH_SetDirection`, `0x6FAFD59C`).
   * - Runs `#10595` (`UNITS_SetAnimStartFrame`) -> `#10819` (`UNITS_UpdateAnimRateAndVelocity`).
   */
  /**
   * S2C 0xAC Send-Other stat list (D2Client.dll 0x6fb5e73c..0x6fb5e85a): the values go into an extra stat list
   * that is summed with the base list, so they add to the motion copies of the anim-rate stats.
   */
  applyAssignStatList(id: number, stats: readonly { readonly statId: number; readonly value: number }[]): void {
    const unit = this.units.get(id)
    if (!unit) return
    for (const st of stats) {
      switch (st.statId) {
        case 67:
          unit.assignDelta67 = (unit.assignDelta67 + st.value) | 0
          unit.stat67 = (unit.stat67 + st.value) | 0
          break
        case 68:
          unit.assignDelta68 = (unit.assignDelta68 + st.value) | 0
          unit.stat68 = (unit.stat68 + st.value) | 0
          break
        case 69:
          unit.assignDelta69 = (unit.assignDelta69 + st.value) | 0
          unit.stat69 = (unit.stat69 + st.value) | 0
          break
        case 93:
          unit.assignDelta93 = (unit.assignDelta93 + st.value) | 0
          unit.stat93 = (unit.stat93 + st.value) | 0
          break
        case 96:
          unit.assignDelta96 = (unit.assignDelta96 + st.value) | 0
          unit.stat96 = (unit.stat96 + st.value) | 0
          break
        case 99:
          unit.assignDelta99 = (unit.assignDelta99 + st.value) | 0
          unit.stat99 = (unit.stat99 + st.value) | 0
          break
        case 102:
          unit.assignDelta102 = (unit.assignDelta102 + st.value) | 0
          unit.stat102 = (unit.stat102 + st.value) | 0
          break
        case 105:
          unit.assignDelta105 = (unit.assignDelta105 + st.value) | 0
          unit.stat105 = (unit.stat105 + st.value) | 0
          break
        default:
          break
      }
    }
  }

  spawnMonster(params: {
    readonly unitId: number
    readonly classId: number
    readonly x: number
    readonly y: number
    readonly mode: number
    readonly direction?: number | undefined
    readonly lifePct?: number | undefined
    readonly isDead?: boolean | undefined
    readonly isAsync?: boolean | undefined
    readonly stat67?: number | undefined
    readonly stat96?: number | undefined
  }): NpcMotionUnit {
    const id = params.unitId >>> 0
    const existing = this.units.get(id)
    if (existing) {
      D2Common_10228(existing)
      if (existing.pDynamicPath) {
        PATH_FreeDynamicPath(existing.pDynamicPath)
      }
      existing.queue.length = 0
      this.units.delete(id)
    }

    const sx = Math.floor(params.x)
    const sy = Math.floor(params.y)
    const room = this.roomStore.findOrCreateRoomAt(sx, sy, null)
    const unit = new NpcMotionUnit({
      unitId: id,
      classId: params.classId,
      mode: params.mode,
      isDead: params.isDead,
      isAsync: params.isAsync,
    })
    if (params.stat67 !== undefined) unit.stat67 = params.stat67 | 0
    if (params.stat96 !== undefined) unit.stat96 = params.stat96 | 0
    if (params.lifePct !== undefined) unit.lifeByte = params.lifePct | 0
    unit.lastServerX = sx
    unit.lastServerY = sy
    unit.stat148 = (sx + sy) & 0xffff

    const path = PATH_AllocDynamicPath(room, sx, sy, unit, 1)
    if (params.direction !== undefined) {
      PATH_SetDirection(path, params.direction & 63)
    }

    if (unit.dwAnimMode === MONMODE_DEATH || unit.dwAnimMode === MONMODE_DEAD || (unit.dwFlags & UNITFLAG_ISDEAD) !== 0) {
      unit.dwFlags = u32(unit.dwFlags | UNITFLAG_ISDEAD)
      if (!hasMonStats2Flag(unit.dwClassId, MONSTATS2_FLAGINDEX.DEADCOL)) {
        PATH_SetUnitDeadCollision(unit, 0)
      }
    }

    this.initAnimStartFrame10595(unit)
    // D2Client.dll 0x6FAFD384..0x6FAFD38F: randomize initial neutral animation frame via unit seed % frameCount.
    if (unit.dwAnimMode === MONMODE_NEUTRAL && unit.wFrameCount > 0x100) {
      const totalFrames = Math.max(1, unit.wFrameCount >> 8)
      const randFrame = ((Math.imul(id, 0x6ac690c5) + 666) >>> 0) % totalFrames
      unit.wFrame = randFrame << 8
    }
    if (unit.dwAnimMode === MONMODE_SEQUENCE && isSubmergeCapableMonsterHcIdx113c(unit.dwClassId)) {
      unit.wFrame = Math.max(0, unit.wFrameCount - 0x100)
      unit.lastAnimRestarted = false
    }
    this.units.set(id, unit)
    this.callbacks.onUnitUpdated?.(unit, unit.dwAnimMode)
    return unit
  }

  /**
   * Remove a monster on `0x0A RemoveGroundUnit` (`D2Common_10228` + drop queue).
   */
  removeMonster(unitId: number): boolean {
    const id = unitId >>> 0
    const unit = this.units.get(id)
    if (!unit) return false
    D2Common_10228(unit)
    if (unit.pDynamicPath) {
      PATH_FreeDynamicPath(unit.pDynamicPath)
    }
    unit.queue.length = 0
    this.units.delete(id)
    return true
  }

  /**
   * `0x15 Reassign` (`D2Client.dll` `0x6FB5F640` -> `0x6FB57E20(unit, x, y, b0A)`):
   * - Early exit if `ISDEAD` or `mode === DT(0)` or `mode === DD(12)`.
   * - Teleports unconditionally via `#10533` (`D2Common_10229`), falling back to `#10075` (`D2Common_10231`).
   */
  reassignMonster(unitId: number, x: number, y: number): NpcMotionUnit | null {
    const unit = this.units.get(unitId >>> 0)
    if (!unit || !unit.pDynamicPath) return null
    if ((unit.dwFlags & UNITFLAG_ISDEAD) !== 0 || unit.dwAnimMode === MONMODE_DEATH || unit.dwAnimMode === MONMODE_DEAD) {
      return unit
    }
    this.roomStore.refreshSyntheticObstacles()
    const sx = toSubTileInt(x)
    const sy = toSubTileInt(y)
    const room = this.roomStore.findOrCreateRoomAt(sx, sy, UNITS_GetRoom(unit))
    if (room) {
      if (!D2Common_10229(unit.pDynamicPath, unit, room, sx, sy)) {
        // D2Client.dll 0x6FB57E20: when #10533 fails, run D2Common.#10509(room, &pt, size, 0x1c09, 1)
        // spiral free-tile search before falling back to #10075 (D2Common_10231).
        let freeX = sx
        let freeY = sy
        let foundFree = false
        for (let r = 1; r <= 8 && !foundFree; r++) {
          for (let dy = -r; dy <= r && !foundFree; dy++) {
            for (let dx = -r; dx <= r && !foundFree; dx++) {
              if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue
              const cx = sx + dx
              const cy = sy + dy
              const cRoom = this.roomStore.findOrCreateRoomAt(cx, cy, room)
              const mask = cRoom?.grid?.get(cx, cy) ?? 0
              if ((mask & 0x1c09) === 0 && !this.callbacks.isSubTileBlocked?.(cx, cy)) {
                freeX = cx
                freeY = cy
                foundFree = true
              }
            }
          }
        }
        const destRoom = this.roomStore.findOrCreateRoomAt(freeX, freeY, room) ?? room
        D2Common_10231(unit.pDynamicPath, unit, destRoom, freeX, freeY)
      }
    }
    // D2Client.dll 0x6FB5F6CF..0x6FB5F6E7: live monster (#10648 == 0) -> #11056(pPath, 0x100).
    PATH_SetFootprintCollisionMask(unit.pDynamicPath, 0x100)
    unit.lastServerX = sx
    unit.lastServerY = sy
    this.callbacks.onUnitUpdated?.(unit, unit.dwAnimMode)
    return unit
  }

  /**
   * Synchronizes fractional sub-tile position (and optional facing) from client-stepped monster movement skills
   * (`#198 DiabRun`, `#352 SerpentCharge`, `#151 Whirlwind`, `#132/#143 Leap/Leap Attack`, `STATE_ATTACHED`)
   * without triggering `onUnitUpdated` overwrite or integer-tile spiral snapping.
   */
  syncSkillDisplacement(unitId: number, x: number, y: number, direction?: number): void {
    const unit = this.units.get(unitId >>> 0)
    if (!unit || !unit.pDynamicPath) return
    const oldSx = unit.pDynamicPath.dwPrecisionX >>> 16
    const oldSy = unit.pDynamicPath.dwPrecisionY >>> 16
    const px = u32(Math.round(x * 65536) + 0x8000)
    const py = u32(Math.round(y * 65536) + 0x8000)
    const sx = px >>> 16
    const sy = py >>> 16
    const movedSubTile = sx !== oldSx || sy !== oldSy
    const hadFootprint = movedSubTile && unit.pDynamicPath.pRoom !== null
      ? PATH_RemoveCollisionFootprintForUnit(unit, true)
      : false
    unit.pDynamicPath.dwPrecisionX = px
    unit.pDynamicPath.dwPrecisionY = py
    const room = this.roomStore.findOrCreateRoomAt(sx, sy, UNITS_GetRoom(unit))
    if (room) {
      unit.pDynamicPath.pRoom = room
    }
    if (hadFootprint && unit.pDynamicPath.pRoom !== null) {
      PATH_AddCollisionFootprintForUnit(unit)
    }
    unit.lastServerX = sx
    unit.lastServerY = sy
    if (direction !== undefined) {
      const d = direction & 0x3f
      unit.pDynamicPath.nDirection = d
      unit.pDynamicPath.nNewDirection = d
    }
  }

  // -------------------------------------------------------------------------
  // NPC Interaction Lock (0x6FAB1E40: C2S 0x59 set / C2S 0x30 clear)
  // -------------------------------------------------------------------------

  /**
   * Set or clear `MonsterData+0x28` bit 0 (`0x6FACB0D6` on `C2S 0x59`, `0x6FAF7C1F` on `C2S 0x30`).
   * On start interaction (`locked = true`), also stops the path via `#10159` (`D2Common_10153`).
   */
  setNpcInteractionLock(unitId: number, locked: boolean): void {
    const unit = this.units.get(unitId >>> 0)
    if (!unit) return
    if (locked) {
      if (unit.pDynamicPath) {
        D2Common_10153(unit.pDynamicPath)
      }
      unit.npcInteractFlags |= 1
    } else {
      unit.npcInteractFlags &= ~1
    }
    this.callbacks.onUnitUpdated?.(unit, unit.dwAnimMode)
  }

  // -------------------------------------------------------------------------
  // Per-Unit Packet Queue (0x6FB5C630 / 0x6FB5BC20) & Immediate Application
  // -------------------------------------------------------------------------

  /**
   * Enqueue a packet for a monster (`0x6FB5C630`), dropping packets for unknown units (`0x6FB5CE20`).
   */
  enqueueCommand(unitId: number, npc: NpcCommandPayload113c): boolean {
    const unit = this.units.get(unitId >>> 0)
    if (!unit) return false
    unit.queue.push({ kind: 'command', npc })
    return true
  }

  /**
   * Drain a monster's queued packets in FIFO order (`0x6FB5BC20`).
   */
  drainUnitQueue(unit: NpcMotionUnit): void {
    while (unit.queue.length > 0) {
      const item = unit.queue.shift()!
      if (!this.units.has(unit.dwUnitId)) return
      if (item.kind === 'command') {
        applyNpcCommand(this, unit, item.npc)
      } else {
        applyGetHit0x0C(this, unit, item.mode, item.lifePct, item.hitClass)
      }
    }
  }

  /**
   * Apply a `0x67..0x6D` `NpcCommandPayload113c` immediately to `unitId` (drops if unknown unit per `0x6FB5CE20`).
   * Runs:
   * 1. Drift check `0x6FADA1B0` if `npc.driftCheckAt !== null`.
   * 2. For `0x6D` (`cmd === 7`), increments stat `0x148` (`0x6FB5F313..0x6FB5F320`).
   * 3. Monster command handler `0x6FAFDC70(unit, npc.cmd, npc.s)`.
   */
  applyCommandForUnit(unitId: number, npc: NpcCommandPayload113c): NpcMotionUnit | null {
    const unit = this.units.get(unitId >>> 0)
    if (!unit) return null
    applyNpcCommand(this, unit, npc)
    return unit
  }

  /**
   * Apply `0x0C NPCGetHit` (`0x6FB5F5F0`): NO drift check (`0x6FADA1B0` is NOT called),
   * updates life / hitClass and switches mode (`GH` or `DT`/`DD`).
   */
  applyGetHitForUnit(
    unitId: number,
    mode: number,
    lifePct: number,
    hitClass?: number,
  ): NpcMotionUnit | null {
    const unit = this.units.get(unitId >>> 0)
    if (!unit) return null
    applyGetHit0x0C(this, unit, mode, lifePct, hitClass)
    return unit
  }

  /**
   * Explicitly revive a dead monster (`0x6FB56210` `UNIT_RestoreAliveFlags`):
   * clears `UNITFLAG_ISDEAD` (`0x10000`), restores living collision (`PATH_SetUnitAliveCollision`),
   * updates `lifeByte`, and transitions to `mode`.
   */
  reviveMonster(unitId: number, lifeByte = 128, mode = MONMODE_NEUTRAL, isReviveState = false): NpcMotionUnit | null {
    const unit = this.units.get(unitId >>> 0)
    if (!unit) return null
    unit.dwFlags = u32((unit.dwFlags & ~(UNITFLAG_ISDEAD | (isReviveState ? 0x40 : 0))) | (isReviveState ? 0x80000000 : 0))
    unit.dwFlagEx = u32(unit.dwFlagEx & ~0x40000)
    PATH_SetUnitAliveCollision(unit, 0)
    if (isReviveState) {
      // D2Client.dll 0x6FB235A9 -> D2Common.#10704 (`D2Common_10214`): recompute collision pattern
      // (remapping 1->3 / 2->4 via MONSTERS_CanBeInTown + UNITFLAG_ISREVIVE) and re-stamp footprint.
      D2Common_10214(unit)
    }
    unit.lifeByte = Math.max(1, Math.min(128, Math.round(lifeByte)))
    this.changeAnimMode0x6FADA6C0(unit, mode, true)
    return unit
  }

  /**
   * `D2Client.dll 0x6FAFD610` (`ClientMonster_ChangeClass`):
   * Updates `dwClassId` (bounds-checked `< 734`), refreshes base velocity (`MonStats.velocity << 8`),
   * resets stats 67/68/69 = 100, sets `MONMODE_NEUTRAL`, and reinitializes anim start frame.
   */
  changeMonsterClass0x6FAFD610(unitId: number, newClassId: number, nextMode: number = MONMODE_NEUTRAL): NpcMotionUnit | null {
    if (!Number.isInteger(newClassId) || newClassId < 0 || newClassId >= MONSTATS_TXT_RECORD_COUNT) {
      return null
    }
    const unit = this.units.get(unitId >>> 0)
    if (!unit) return null
    unit.dwClassId = newClassId
    unit.stat67 = 100
    unit.stat68 = 100
    unit.stat69 = 100
    unit.dwAnimMode = nextMode
    const rec = getMonsterPathRecord(newClassId)
    if (unit.pDynamicPath) {
      PATH_SetVelocity(unit.pDynamicPath, rec.velocity << 8)
    }
    this.initAnimStartFrame10595(unit)
    if (unit.wFrameCount > 0x100) {
      const totalFrames = Math.max(1, unit.wFrameCount >> 8)
      const randFrame = ((Math.imul(unit.dwUnitId ^ newClassId, 0x6ac690c5) + 666) >>> 0) % totalFrames
      unit.wFrame = randFrame << 8
    }
    this.callbacks.onUnitUpdated?.(unit, nextMode, true)
    return unit
  }

  /** `0x6FADA1B0(unit, x, y, 0, 0, 0)`: drift check and conditional snap. */
  runDriftCheck0x6FADA1B0(unit: NpcMotionUnit, x: number, y: number, flag: 0 | 1 | 2 = 0): boolean {
    return runDriftCheckImpl(this, unit, x, y, flag)
  }

  /** `0x6FAFDC70(unit, cmd, s)`: dispatch `cmd` (`0x00..0x1D`) using 7-dword parameter block `s`. */
  executeCmd0x6FAFDC70(
    unit: NpcMotionUnit,
    cmd: number,
    s: readonly [number, number, number, number, number, number, number | null] | null,
  ): void {
    executeCmdImpl(this, unit, cmd, s)
  }

  /** `0x6FADA6C0` -> `#11090` (`UNITS_ChangeAnimMode`). */
  changeAnimMode0x6FADA6C0(unit: NpcMotionUnit, newMode: number, forceRestart = false): boolean {
    return changeAnimModeImpl(this, unit, newMode, forceRestart)
  }

  /** `#10595` (`UNITS_SetAnimStartFrame`). */
  initAnimStartFrame10595(unit: NpcMotionUnit): void {
    initAnimStartFrameImpl(this, unit)
  }

  /** `#10819` (`UNITS_UpdateAnimRateAndVelocity`). */
  updateAnimRateAndVelocity10819(
    unit: NpcMotionUnit,
    precomputedMetrics?: { readonly frameCount: number; readonly animSpeed: number } | undefined,
  ): void {
    updateAnimRateAndVelocityImpl(this, unit, precomputedMetrics)
  }

  /**
   * Advance all monster units by one 40 ms game tick (`0x6FB58110` -> `0x6FADB1E0`):
   * For each monster:
   * 1. Run `stepMonster0x6FAFF4A0(unit)`.
   * 2. Drain `unit.queue` in FIFO order (`0x6FB5BC20`).
   */
  tick(): void {
    this.roomStore.refreshSyntheticObstacles()
    const snapshot = [...this.units.values()]
    for (const unit of snapshot) {
      if (!this.units.has(unit.dwUnitId)) continue
      this.stepMonster0x6FAFF4A0(unit)
      if (this.units.has(unit.dwUnitId) && unit.queue.length > 0) {
        this.drainUnitQueue(unit)
      }
    }
  }

  /**
   * Refresh synthetic obstacles once per world tick before per-unit `tickUnit` stepping.
   */
  beginWorldTick(): void {
    this.roomStore.refreshSyntheticObstacles()
  }

  /**
   * Advance a single monster unit (`0x6FADB1E0 -> 0x6FAFF4A0 + 0x6FB5BC20`) inside the world's
   * strict 8-table phase order (`0x6FB58110`) after unit overlays have been advanced.
   */
  tickUnit(unitId: number): void {
    const unit = this.units.get(unitId)
    if (!unit) return
    this.stepMonster0x6FAFF4A0(unit)
    if (this.units.has(unit.dwUnitId) && unit.queue.length > 0) {
      this.drainUnitQueue(unit)
    }
  }

  /** `0x6FAFF4A0(unit)`: advances one monster by one 40 ms tick. */
  stepMonster0x6FAFF4A0(unit: NpcMotionUnit): void {
    stepMonsterImpl(this, unit)
  }

  /** @internal `0x6FAFDA60(unit)`: dispatches mode-end transition (delegates to `npc-anim-step.ts`). */
  handleModeEnd0x6FAFDA60(unit: NpcMotionUnit): void {
    handleModeEndImpl(this, unit)
  }
}
