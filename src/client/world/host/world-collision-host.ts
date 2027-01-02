/**
 * Host callback setters, packed-int collision overrides, and sub-tile collision query helpers for `ClientWorld`.
 */

import { COLLIDE_BLANK, COLLIDE_MASK_INVALID } from '../../../common/path/collision.ts'
import {
  COLLIDE_DOOR,
  COLLIDE_MASK_PLAYER_PATH,
  COLLIDE_MISSILE_BARRIER,
  COLLIDE_NO_PATH,
  COLLIDE_OBJECT,
  COLLIDE_PET,
  COLLIDE_VISIBLE,
  COLLISION_ResetMaskWithPattern,
  COLLISION_SetMaskWithPattern,
  getMissileTerrainCollisionMask113c,
  toSubTileInt,
} from '../../../common/path/index.ts'
import { getMissileSizeFootprintOffsets113c } from '../../../common/skills/missile-size-footprint-113c.ts'
import { CANONICAL_113C_OBJECTS } from '../../../common/world/objects-meta.ts'
import { decodeDt1TileFootstepMaterial0x6FAD1E80 } from '../../audio/footstep-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { EXPLICIT_BLOCKED_SUBTILE_BITS, packSubTile, PATTERN1_CROSS_OFFSETS } from './tracked-string-set.ts'
import type { ClientWorldHostContext } from './world-host-context.ts'

/**
 * Monotonically increasing revision counter for map/sub-tile collision state.
 */
export function getCollisionRevision(ctx: ClientWorldHostContext): number {
  if (ctx._collisionContextGetter !== null) {
    const nextKey = ctx._collisionContextGetter()
    if (nextKey !== ctx._collisionContextKey) {
      ctx._collisionContextKey = nextKey
      ctx._collisionRevision++
    }
  }
  return ctx._collisionRevision
}

/**
 * Registers the D2Common #10754 stand-in (room of a sub-tile plus its near rooms) the Compelling Orb death show
 * (0x6fb030d0) uses to find the Durance stairs. `null` unregisters it; the show then fails fast.
 */
export function setNearRoomObjectFinder(ctx: ClientWorldHostContext, finder: ((subX: number, subY: number, classId: number) => ClientUnit | null) | null): void {
  ctx._nearRoomObjectFinder = finder
}

/**
 * Registers the DT1 floor-tile `materialFlags` getter (`D2Client.dll 0x6FAD26A0`) so footstep
 * audio resolves snow (`0x400`) / wood (`0x80`) / etc. from the active `LevelView`.
 */
export function setTileMaterialGetter(ctx: ClientWorldHostContext, getter: ((subX: number, subY: number) => number) | null): void {
  ctx._tileMaterialGetter = getter
}

/**
 * Queries the decoded DT1 footstep material (`1..6`, or `undefined` to fall back to `SoundEnviron.material1`)
 * at world sub-tile `(subX, subY)` (`D2Client.dll 0x6FAD26A0` -> `0x6FAD1E80`).
 */
export function queryTileFootstepMaterial(ctx: ClientWorldHostContext, subX: number, subY: number): number | undefined {
  const getter = ctx._tileMaterialGetter
  if (!getter) return undefined
  const flags = getter(Math.trunc(subX), Math.trunc(subY))
  if (flags > 0) {
    const mat = decodeDt1TileFootstepMaterial0x6FAD1E80(flags)
    if (mat > 0) return mat
  }
  return undefined
}

/**
 * Registers the active-speech query (`D2Client.dll 0x6FB37BD0`) used by `0x6FAD371F` to suppress
 * GH/KB hit vocals while speech is playing.
 */
export function setIsSpeechPlayingGetter(ctx: ClientWorldHostContext, getter: (() => boolean) | null): void {
  ctx._isSpeechPlayingGetter = getter
}

/**
 * Registers an optional world sub-tile collision callback (`true` = blocked wall/obstacle).
 */
export function setCollisionChecker(ctx: ClientWorldHostContext, checker: ((subX: number, subY: number) => boolean) | null, contextGetter?: (() => unknown) | null): void {
  ctx._collisionChecker = checker
  ctx._collisionContextGetter = contextGetter ?? null
  ctx._collisionContextKey = contextGetter ? contextGetter() : null
  ctx._collisionRevision++
}

/**
 * Registers an optional world sub-tile missile collision callback (`true` = missile blocked).
 * In 1.13c (`D2Client.dll` `0x6FB81340` / `D2Game.dll` `0x6FD2A5B0`), flying missiles
 * (`CollideType` 1, 3, 6) check `COLLIDE_MISSILE_BARRIER | COLLIDE_DOOR` (`0x0804`),
 * floor-hugging missiles (`CollideType` 8) check `0x0805`, and `CollideType` 0 checks `0`.
 */
export function setMissileCollisionChecker(ctx: ClientWorldHostContext, checker: ((subX: number, subY: number, collideType: number) => boolean) | null): void {
  ctx._missileCollisionChecker = checker
  ctx._collisionRevision++
}

/**
 * Registers a raw 1.13c collision bitmask callback (`D2Common.#10839` LOS `0x0002` `COLLIDE_VISIBLE`, etc.).
 */
export function setCollisionMaskChecker(ctx: ClientWorldHostContext, checker: ((subX: number, subY: number, maskBits: number) => boolean) | null): void {
  ctx._collisionMaskChecker = checker
  ctx._collisionRevision++
}

/**
 * Registers a raw 16-bit collision-word reader (`D2Common.COLLISION_CheckCollisionMask` `0x6FD9B510`),
 * returning `COLLIDE_MASK_INVALID` (`0x0027`) for out-of-bounds/void cells or `undefined` when no
 * level collision grid is installed.
 */
export function setCollisionWordReader(ctx: ClientWorldHostContext, reader: ((subX: number, subY: number) => number | undefined) | null): void {
  ctx._collisionWordReader = reader
  ctx._collisionRevision++
}

function rebuildOverrideCellBits(ctx: ClientWorldHostContext, key: number): void {
  let setBits = ctx._explicitBlockedBits.get(key) ?? 0
  let clearBits = 0
  for (const fp of ctx._objectCollisionFootprints.values()) {
    for (let i = 0; i < fp.keys.length; i += 1) {
      if (fp.keys[i] === key) {
        setBits |= fp.setBits
        clearBits |= fp.clearBits
        break
      }
    }
  }
  setBits &= 0xffff
  clearBits &= 0xffff
  if (setBits === 0) {
    ctx._overrideSetBits.delete(key)
  } else {
    ctx._overrideSetBits.set(key, setBits)
  }
  if (clearBits === 0) {
    ctx._overrideClearBits.delete(key)
  } else {
    ctx._overrideClearBits.set(key, clearBits)
  }
}

/**
 * Marks or unmarks an individual sub-tile `(subX, subY)` as blocked for walk and missile collision.
 */
export function setSubTileBlocked(ctx: ClientWorldHostContext, subX: number, subY: number, blocked = true): void {
  const key = packSubTile(toSubTileInt(subX), toSubTileInt(subY))
  const prev = ctx._explicitBlockedBits.get(key) ?? 0
  const next = blocked ? EXPLICIT_BLOCKED_SUBTILE_BITS : 0
  if (next === prev) return
  if (next === 0) {
    ctx._explicitBlockedBits.delete(key)
    rebuildOverrideCellBits(ctx, key)
  } else {
    ctx._explicitBlockedBits.set(key, next)
    ctx._overrideSetBits.set(key, ((ctx._overrideSetBits.get(key) ?? 0) | next) & 0xffff)
  }
  ctx._collisionRevision++
}

/** Sets or clears per-subtile static collision clear-mask bits (e.g. open doors clearing `COLLIDE_DOOR`). */
export function setSubTileClearBits113c(ctx: ClientWorldHostContext, subX: number, subY: number, mask: number, enabled = true): void {
  const bits = mask & 0xffff
  if (bits === 0) return
  const key = packSubTile(toSubTileInt(subX), toSubTileInt(subY))
  const prev = ctx._overrideClearBits.get(key) ?? 0
  const next = enabled ? (prev | bits) & 0xffff : (prev & ~bits) & 0xffff
  if (next === prev) return
  if (next === 0) {
    ctx._overrideClearBits.delete(key)
  } else {
    ctx._overrideClearBits.set(key, next)
  }
  ctx._collisionRevision++
}

/** Stamps collision bitmask `mask` at sub-tile `(subX, subY)` (`D2Common.#10588` pattern 1). */
export function setSubTileCollisionBits(ctx: ClientWorldHostContext, subX: number, subY: number, mask: number): void {
  const bits = mask & 0xffff
  if (bits === 0) return
  const key = packSubTile(toSubTileInt(subX), toSubTileInt(subY))
  const prev = ctx._dynamicSubTileCollisionBits.get(key) ?? 0
  const next = (prev | bits) & 0xffff
  if (next !== prev) {
    ctx._dynamicSubTileCollisionBits.set(key, next)
    ctx._collisionRevision++
  }
}

/** Clears collision bitmask `mask` at sub-tile `(subX, subY)` (`D2Common.#11073` pattern 1, e.g. `0x6FB22290`). */
export function clearSubTileCollisionBits(ctx: ClientWorldHostContext, subX: number, subY: number, mask: number): void {
  const bits = mask & 0xffff
  if (bits === 0 || ctx._dynamicSubTileCollisionBits.size === 0) return
  const key = packSubTile(toSubTileInt(subX), toSubTileInt(subY))
  const prev = ctx._dynamicSubTileCollisionBits.get(key) ?? 0
  if (prev === 0) return
  const next = (prev & ~bits) & 0xffff
  if (next === 0) {
    ctx._dynamicSubTileCollisionBits.delete(key)
  } else {
    ctx._dynamicSubTileCollisionBits.set(key, next)
  }
  if (next !== prev) {
    ctx._collisionRevision++
  }
}

/** Reads dynamic collision bitmask stamped at sub-tile `(subX, subY)`. */
export function getSubTileCollisionBits(ctx: ClientWorldHostContext, subX: number, subY: number): number {
  if (ctx._dynamicSubTileCollisionBits.size === 0) return 0
  return ctx._dynamicSubTileCollisionBits.get(packSubTile(toSubTileInt(subX), toSubTileInt(subY))) ?? 0
}

/**
 * Stamps a collision bitmask using `D2Common.#10565` (`COLLISION_SetMaskWithPattern`, `0x6FD9BE90`)
 * on the containing `PathRoom` and mirrors the same footprint into `_dynamicSubTileCollisionBits`.
 * When revealed rooms are active and `(fromX, fromY)` is supplied, checks `0x6FAB1400` and returns `false` on `NULL`.
 */
export function setSubTileCollisionPattern113c(ctx: ClientWorldHostContext, subX: number, subY: number, pattern: number, mask: number, fromX?: number, fromY?: number): boolean {
  return applySubTileCollisionPattern113c(ctx, subX, subY, pattern, mask, true, fromX, fromY)
}

/**
 * Clears a collision bitmask using `D2Common.#11073` (`COLLISION_ResetMaskWithPattern`, `0x6FD9BCF0`)
 * on the containing `PathRoom` and mirrors the same footprint into `_dynamicSubTileCollisionBits`.
 * When revealed rooms are active and `(fromX, fromY)` is supplied, checks `0x6FAB1400` and returns `false` on `NULL`.
 */
export function clearSubTileCollisionPattern113c(ctx: ClientWorldHostContext, subX: number, subY: number, pattern: number, mask: number, fromX?: number, fromY?: number): boolean {
  return applySubTileCollisionPattern113c(ctx, subX, subY, pattern, mask, false, fromX, fromY)
}

function applySubTileCollisionPattern113c(ctx: ClientWorldHostContext, subX: number, subY: number, pattern: number, mask: number, set: boolean, fromX?: number, fromY?: number): boolean {
  const ix = toSubTileInt(subX)
  const iy = toSubTileInt(subY)
  if (ctx._revealedRooms.size > 0 && fromX !== undefined && fromY !== undefined) {
    const rooms = ctx.resolveNearRoom0x6FAB1400(fromX, fromY, ix, iy)
    if (rooms.fromArea <= 0 || rooms.targetArea <= 0) return false
  }
  const bits = mask & 0xffff
  if (bits !== 0 && pattern >= 1 && pattern <= 5) {
    const write = (cx: number, cy: number, m: number): void => {
      if (set) {
        ctx.setSubTileCollisionBits(cx, cy, m)
      } else {
        ctx.clearSubTileCollisionBits(cx, cy, m)
      }
    }
    const writePlus = (m: number): void => {
      write(ix, iy, m)
      write(ix - 1, iy, m)
      write(ix + 1, iy, m)
      write(ix, iy - 1, m)
      write(ix, iy + 1, m)
    }
    const writeBox = (m: number): void => {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          write(ix + dx, iy + dy, m)
        }
      }
    }
    switch (pattern) {
      case 1:
        writePlus(bits)
        write(ix, iy, COLLIDE_NO_PATH)
        break
      case 2:
        writeBox(bits)
        writePlus(COLLIDE_NO_PATH)
        break
      case 3:
        writePlus(bits)
        write(ix, iy, COLLIDE_PET)
        break
      case 4:
        writeBox(bits)
        writePlus(COLLIDE_PET)
        break
      case 5:
        writePlus(bits)
        break
    }
  }
  const room = ctx.npcMotion.findOrCreateRoomAt(ix, iy, null)
  if (room) {
    if (set) {
      COLLISION_SetMaskWithPattern(room, ix, iy, pattern, bits)
    } else {
      COLLISION_ResetMaskWithPattern(room, ix, iy, pattern, bits)
    }
  }
  return true
}

/**
 * Reads the effective 16-bit 1.13c collision word at `(subX, subY)` across near-room bounds,
 * dynamic collision overrides, stamped object/door footprints, the level collision grid
 * (`_collisionWordReader` or `_collisionChecker` fallback), and `NpcMotion` rooms.
 */
export function getSubTileCollisionWord113c(ctx: ClientWorldHostContext, subX: number, subY: number, fromX?: number, fromY?: number): number {
  const ix = toSubTileInt(subX)
  const iy = toSubTileInt(subY)
  if (ctx._revealedRooms.size > 0 && fromX !== undefined && fromY !== undefined) {
    const rooms = ctx.resolveNearRoom0x6FAB1400(fromX, fromY, ix, iy)
    if (rooms.fromArea <= 0 || rooms.targetArea <= 0) return 0x0027
  }
  let bits = 0
  let hasAuthoritativeWord = false
  if (ctx._collisionWordReader !== null) {
    const word = ctx._collisionWordReader(ix, iy)
    if (word !== undefined) {
      bits = word & 0xffff
      hasAuthoritativeWord = true
    }
  } else if (ctx._collisionChecker !== null && ctx._collisionChecker(ix, iy)) {
    bits = 0x0401
  }
  // Read-only query: consult only existing explicit PathRooms (never create a synthetic room
  // or bake 1-bit `isSubTileBlocked` back into `bits` as `0x0001`). Overlapping 1-tile
  // `COLLIDE_MASK_INVALID` (0x27) border padding from an adjacent LevelView must not mask an
  // authoritative non-blank cell from the neighbour LevelView; keep only dynamic bits.
  const room = ctx.npcMotion.findExistingExplicitRoomAt(ix, iy)
  if (room?.grid) {
    const roomWord = room.grid.get(ix, iy) & 0xffff
    if (
      hasAuthoritativeWord &&
      (bits & COLLIDE_BLANK) === 0 &&
      (roomWord & COLLIDE_BLANK) !== 0
    ) {
      bits |= roomWord & ~COLLIDE_MASK_INVALID
    } else {
      bits |= roomWord
    }
  }
  if (
    ctx._overrideClearBits.size !== 0 ||
    ctx._overrideSetBits.size !== 0 ||
    ctx._dynamicSubTileCollisionBits.size !== 0
  ) {
    const key = packSubTile(ix, iy)
    if (ctx._overrideClearBits.size !== 0) {
      const clear = ctx._overrideClearBits.get(key)
      if (clear !== undefined) bits &= ~clear
    }
    if (ctx._overrideSetBits.size !== 0) {
      const set = ctx._overrideSetBits.get(key)
      if (set !== undefined) bits |= set
    }
    if (ctx._dynamicSubTileCollisionBits.size !== 0) {
      const dyn = ctx._dynamicSubTileCollisionBits.get(key)
      if (dyn !== undefined) bits |= dyn
    }
  }
  return bits & 0xffff
}

/**
 * Tests whether sub-tile `(subX, subY)` carries any collision bit in `mask` across dynamic overrides,
 * existing explicit `NpcMotion` `PathRoom` grids, per-bit set/clear overrides, `_collisionWordReader`,
 * `_collisionMaskChecker`, and `_collisionChecker` / `_missileCollisionChecker` fallbacks.
 */
export function isSubTileBlockedByMask113c(ctx: ClientWorldHostContext, subX: number, subY: number, mask: number, fromX?: number, fromY?: number): boolean {
  if (mask === 0) return false
  const ix = toSubTileInt(subX)
  const iy = toSubTileInt(subY)
  if (ctx._revealedRooms.size > 0 && fromX !== undefined && fromY !== undefined) {
    const rooms = ctx.resolveNearRoom0x6FAB1400(fromX, fromY, ix, iy)
    if (rooms.fromArea <= 0 || rooms.targetArea <= 0) return true
  }
  let clearBits = 0
  if (
    ctx._dynamicSubTileCollisionBits.size !== 0 ||
    ctx._overrideSetBits.size !== 0 ||
    ctx._overrideClearBits.size !== 0
  ) {
    const key = packSubTile(ix, iy)
    if (ctx._dynamicSubTileCollisionBits.size !== 0) {
      const dynBits = ctx._dynamicSubTileCollisionBits.get(key)
      if (dynBits !== undefined && (dynBits & mask) !== 0) return true
    }
    if (ctx._overrideSetBits.size !== 0) {
      const setBits = ctx._overrideSetBits.get(key)
      if (setBits !== undefined && (setBits & mask) !== 0) return true
    }
    if (ctx._overrideClearBits.size !== 0) {
      clearBits = ctx._overrideClearBits.get(key) ?? 0
    }
  }
  const effectiveMask = mask & ~clearBits & 0xffff
  if (effectiveMask === 0) return false
  const room = ctx.npcMotion.findExistingExplicitRoomAt(ix, iy)
  if (ctx._collisionWordReader !== null) {
    const word = ctx._collisionWordReader(ix, iy)
    if (word !== undefined) {
      if ((word & effectiveMask) !== 0) return true
      if (room?.grid) {
        const roomWord = room.grid.get(ix, iy) & 0xffff
        const mergedRoomWord =
          (word & COLLIDE_BLANK) === 0 && (roomWord & COLLIDE_BLANK) !== 0
            ? roomWord & ~COLLIDE_MASK_INVALID
            : roomWord
        if ((mergedRoomWord & effectiveMask) !== 0) return true
      }
      return false
    }
  }
  if (room?.grid && (room.grid.get(ix, iy) & effectiveMask) !== 0) return true
  if (ctx._collisionMaskChecker !== null) {
    return ctx._collisionMaskChecker(ix, iy, effectiveMask)
  }
  const legacyCheckerMask =
    ctx._collisionWordReader === null && ctx._missileCollisionChecker === null ? 0x0901 : 0x0101
  if (
    ctx._collisionChecker !== null &&
    (effectiveMask & legacyCheckerMask) !== 0 &&
    ctx._collisionChecker(ix, iy)
  ) {
    return true
  }
  if (
    ctx._missileCollisionChecker !== null &&
    (effectiveMask & 0x0004) !== 0 &&
    ctx._missileCollisionChecker(ix, iy, 6)
  ) {
    return true
  }
  return false
}

export function hasCollisionData(ctx: ClientWorldHostContext): boolean {
  return (
    ctx._collisionChecker !== null ||
    ctx._missileCollisionChecker !== null ||
    ctx._collisionMaskChecker !== null ||
    ctx._collisionWordReader !== null ||
    ctx._overrideSetBits.size > 0 ||
    ctx._dynamicSubTileCollisionBits.size > 0
  )
}

/**
 * 1.13c player collision pattern 1 (`dwUnitSize = 2`, 5-cell `+` cross) against `0x1C09`,
 * excluding the local player's own `COLLIDE_NO_PATH (0x1000)` center and the chased target's
 * `COLLIDE_NO_PATH` footprint.
 */
export function isSubTileBlockedForPlayerPattern1(ctx: ClientWorldHostContext, subX: number, subY: number, selfX?: number, selfY?: number, targetUnit?: ClientUnit): boolean {
  if (!ctx.hasCollisionData()) return false
  const bx = toSubTileInt(subX)
  const by = toSubTileInt(subY)
  const hasSelf = selfX !== undefined && selfY !== undefined && (selfX !== 0 || selfY !== 0)
  const sx = hasSelf ? toSubTileInt(selfX) : 0
  const sy = hasSelf ? toSubTileInt(selfY) : 0
  const hasTarget = targetUnit !== undefined && (targetUnit.x !== 0 || targetUnit.y !== 0)
  const tx = hasTarget ? toSubTileInt(targetUnit.x) : 0
  const ty = hasTarget ? toSubTileInt(targetUnit.y) : 0
  const targetSize = hasTarget ? ctx.getUnitSizeX(targetUnit) : 0
  for (let i = 0; i < PATTERN1_CROSS_OFFSETS.length; i += 1) {
    const [dx, dy] = PATTERN1_CROSS_OFFSETS[i]!
    const cx = bx + dx
    const cy = by + dy
    let word = ctx.getSubTileCollisionWord113c(cx, cy) & COLLIDE_MASK_PLAYER_PATH
    if (word === 0) continue
    if (hasSelf && cx === sx && cy === sy) {
      word &= ~COLLIDE_NO_PATH
    }
    if (hasTarget && word !== 0) {
      const adx = Math.abs(cx - tx)
      const ady = Math.abs(cy - ty)
      if (targetSize >= 3 ? adx + ady <= 1 : adx === 0 && ady === 0) {
        word &= ~COLLIDE_NO_PATH
      }
    }
    if (word !== 0) return true
  }
  return false
}

/** Re-applies active object/door footprints into explicit `NpcMotion` `PathRoom` grids after room sync. */
export function reapplyObjectCollisionFootprintsToExplicitRooms(ctx: ClientWorldHostContext): void {
  if (!ctx.npcMotion.hasExplicitRooms() || ctx._objectCollisionFootprints.size === 0) return
  for (const fp of ctx._objectCollisionFootprints.values()) {
    for (let i = 0; i < fp.coords.length; i += 1) {
      const [sx, sy] = fp.coords[i]!
      const room = ctx.npcMotion.findExistingExplicitRoomAt(sx, sy)
      if (!room?.grid) continue
      let word = room.grid.get(sx, sy)
      if (fp.clearBits !== 0) word &= ~fp.clearBits
      if (fp.setBits !== 0) word |= fp.setBits
      room.grid.set(sx, sy, word & 0xffff)
    }
  }
}

/**
 * 1.13c object & door collision footprint (`D2Common.UNITS_GetCollisionMask` `0x6FD7FF30` +
 * `UNITS_BlockCollisionPath` `0x6FD81850` / `UNITS_FreeCollisionPath` `0x6FD818C0`).
 * - `HasCollision[mode] === 1` stamps `COLLIDE_OBJECT (0x0400)` or `COLLIDE_DOOR (0x0800)`
 *   into `_overrideSetBits`.
 * - Town portals (`subClass & 0x04`) return `0x8000` (`COLLIDE_CORPSE`), which never blocks
 *   walking (`0x1c09`) or missiles (`0x0004`/`0x0005`).
 * - Objects with `BlockMissile === 1` or doors with `BlocksVis === 1` (`0x0806` / `0x0804` / `0x0404`)
 *   also include `COLLIDE_MISSILE_BARRIER (0x0004)` (and `COLLIDE_VISIBLE (0x0002)`).
 * - Open doors (`isDoor === true && HasCollision[mode] === 0`) and open MephistoBridge/HellGate
 *   (`classId === 341 || 342` in `mode === 2`) record `_overrideClearBits` to clear their static
 *   `COLLIDE_DOOR` bits (`UNITS_FreeCollisionPath` `0x6FD818C0`).
 */
export function updateObjectCollisionFootprint(ctx: ClientWorldHostContext, unit: ClientUnit, forceClearDoorCollision = false): void {
  if (unit.unitType !== 'object') return
  const unitKey = unit.key
  ctx.clearObjectCollisionFootprint(unitKey)
  if (unit.hidden || unit.dead) return
  if (unit.x === 0 && unit.y === 0) return
  const meta = unit.objectMeta ?? CANONICAL_113C_OBJECTS[unit.classId]
  // 1.13c `UNITS_GetCollisionMask` (0x6fd7ff30): `subClass & OBJSUBCLASS_TOWNPORTAL (0x04)` -> `0x8000`
  if (((meta?.subClass ?? 0) & 0x04) !== 0) return

  const hasExplicit = ctx.npcMotion.hasExplicitRooms()
  const recordFootprint = (
    coords: [number, number][],
    setBits: number,
    clearBits: number,
  ): void => {
    const keys: number[] = []
    for (let i = 0; i < coords.length; i += 1) {
      const [sx, sy] = coords[i]!
      const k = packSubTile(sx, sy)
      keys.push(k)
      if (setBits !== 0) {
        ctx._overrideSetBits.set(k, ((ctx._overrideSetBits.get(k) ?? 0) | setBits) & 0xffff)
      }
      if (clearBits !== 0) {
        ctx._overrideClearBits.set(k, ((ctx._overrideClearBits.get(k) ?? 0) | clearBits) & 0xffff)
      }
      if (hasExplicit) {
        const room = ctx.npcMotion.findExistingExplicitRoomAt(sx, sy)
        if (room?.grid) {
          let word = room.grid.get(sx, sy)
          if (clearBits !== 0) word &= ~clearBits
          if (setBits !== 0) word |= setBits
          room.grid.set(sx, sy, word & 0xffff)
        }
      }
    }
    ctx._objectCollisionFootprints.set(unitKey, { keys, coords, setBits, clearBits })
    ctx._collisionRevision++
  }

  if ((unit.classId === 341 || unit.classId === 342) && unit.mode === 2) {
    const halfX = Math.max(3, Math.ceil((meta?.sizeX ?? 11) / 2) + 1)
    const halfY = Math.max(2, Math.ceil((meta?.sizeY ?? 5) / 2) + 1)
    const cx = toSubTileInt(unit.x)
    const cy = toSubTileInt(unit.y)
    const coords: [number, number][] = []
    for (let sy = cy - halfY; sy <= cy + halfY; sy++) {
      for (let sx = cx - halfX; sx <= cx + halfX; sx++) {
        coords.push([sx, sy])
      }
    }
    recordFootprint(coords, 0, 0x0c0f)
    return
  }

  const sizeX = meta?.sizeX ?? 0
  const sizeY = meta?.sizeY ?? 0
  if (sizeX <= 0 || sizeY <= 0) return
  // 1.13c `Objects.txt` `HasCollision0..7`: collision is per anim-mode.
  const hcMask = meta?.hasCollisionMask ?? 0
  const modeBit = unit.mode >= 0 && unit.mode <= 7 ? unit.mode : 0
  const hasCollision =
    forceClearDoorCollision && meta?.isDoor === true
      ? false
      : ((hcMask >>> modeBit) & 1) !== 0
  const left = toSubTileInt(unit.x) - (sizeX >>> 1)
  const bottom = toSubTileInt(unit.y) - (sizeY >>> 1)
  const isDoor = meta?.isDoor === true
  const blocksVis = meta?.blocksVis === true
  const blockMissile = meta?.blockMissile === true || (isDoor && blocksVis)
  const objMask =
    (isDoor ? COLLIDE_DOOR : COLLIDE_OBJECT) |
    (blocksVis ? COLLIDE_VISIBLE : 0) |
    (blockMissile ? COLLIDE_MISSILE_BARRIER : 0)
  const coords: [number, number][] = []
  for (let sy = bottom; sy < bottom + sizeY; sy++) {
    for (let sx = left; sx < left + sizeX; sx++) {
      coords.push([sx, sy])
    }
  }
  if (!hasCollision) {
    if (isDoor) {
      recordFootprint(coords, 0, objMask)
    }
    return
  }
  recordFootprint(coords, objMask, 0)
}

/** Clears an object unit's stamped collision footprint (unit removal / world reset). */
export function clearObjectCollisionFootprint(ctx: ClientWorldHostContext, unitKey: string): void {
  const prev = ctx._objectCollisionFootprints.get(unitKey)
  if (prev === undefined) return
  ctx._objectCollisionFootprints.delete(unitKey)
  const hasExplicit = ctx.npcMotion.hasExplicitRooms()
  for (let i = 0; i < prev.keys.length; i += 1) {
    const k = prev.keys[i]!
    rebuildOverrideCellBits(ctx, k)
    if (hasExplicit && prev.setBits !== 0) {
      const [sx, sy] = prev.coords[i]!
      const room = ctx.npcMotion.findExistingExplicitRoomAt(sx, sy)
      if (room?.grid) {
        const remainingSet = ctx._overrideSetBits.get(k) ?? 0
        const clearNow = prev.setBits & ~remainingSet
        if (clearNow !== 0) {
          room.grid.set(sx, sy, room.grid.get(sx, sy) & ~clearNow & 0xffff)
        }
      }
    }
  }
  ctx._collisionRevision++
}

/**
 * Returns `true` when sub-tile `(subX, subY)` is blocked by a map wall/obstacle/closed door for walking.
 */
export function isSubTileBlocked(ctx: ClientWorldHostContext, subX: number, subY: number, dynamicMask = 0x0101): boolean {
  const ix = toSubTileInt(subX)
  const iy = toSubTileInt(subY)
  let clearBits = 0
  if (
    ctx._overrideSetBits.size !== 0 ||
    ctx._overrideClearBits.size !== 0 ||
    (dynamicMask !== 0 && ctx._dynamicSubTileCollisionBits.size !== 0)
  ) {
    const key = packSubTile(ix, iy)
    if (ctx._overrideSetBits.size !== 0) {
      const setBits = ctx._overrideSetBits.get(key)
      if (setBits !== undefined && (setBits & COLLIDE_MASK_PLAYER_PATH) !== 0) return true
    }
    if (dynamicMask !== 0 && ctx._dynamicSubTileCollisionBits.size !== 0) {
      const dynBits = ctx._dynamicSubTileCollisionBits.get(key)
      if (dynBits !== undefined && (dynBits & dynamicMask) !== 0) return true
    }
    if (ctx._overrideClearBits.size !== 0) {
      clearBits = ctx._overrideClearBits.get(key) ?? 0
    }
  }
  if (clearBits !== 0) {
    if (ctx._collisionWordReader !== null) {
      const word = ctx._collisionWordReader(ix, iy)
      if (word !== undefined) {
        return ((word & ~clearBits) & COLLIDE_MASK_PLAYER_PATH) !== 0
      }
    }
    return false
  }
  if (ctx._collisionChecker) {
    return Boolean(ctx._collisionChecker(ix, iy))
  }
  return false
}

/**
 * Returns `true` when sub-tile `(subX, subY)` blocks a missile with the given 1.13c `CollideType`
 * (`D2Game.dll` `0x6FD2D928` terrain mask via {@link getMissileTerrainCollisionMask113c}).
 */
export function isSubTileMissileBlocked(ctx: ClientWorldHostContext, subX: number, subY: number, collideType = 3, missileSize = 1): boolean {
  const terrainMask = getMissileTerrainCollisionMask113c(collideType)
  if (terrainMask === 0) return false
  // Missiles use corner-origin 16.16 >> 16 sub-tile coordinates (matching pathEnteredNewSubtile).
  const baseX = Math.floor(subX)
  const baseY = Math.floor(subY)
  const offsets = getMissileSizeFootprintOffsets113c(missileSize)
  const hasOverrides =
    ctx._overrideSetBits.size !== 0 ||
    ctx._overrideClearBits.size !== 0 ||
    ctx._dynamicSubTileCollisionBits.size !== 0
  for (const [dx, dy] of offsets) {
    const ix = baseX + dx
    const iy = baseY + dy
    let clearBits = 0
    if (hasOverrides) {
      const key = packSubTile(ix, iy)
      if (ctx._overrideSetBits.size !== 0) {
        const setBits = ctx._overrideSetBits.get(key)
        if (setBits !== undefined && (setBits & terrainMask) !== 0) return true
      }
      if (ctx._dynamicSubTileCollisionBits.size !== 0) {
        const dynBits = ctx._dynamicSubTileCollisionBits.get(key)
        if (dynBits !== undefined && (dynBits & terrainMask) !== 0) return true
      }
      if (ctx._overrideClearBits.size !== 0) {
        clearBits = ctx._overrideClearBits.get(key) ?? 0
      }
    }
    if (clearBits !== 0) {
      if (ctx._collisionWordReader !== null) {
        const word = ctx._collisionWordReader(ix, iy)
        if (word !== undefined) {
          if (((word & ~clearBits) & terrainMask) !== 0) return true
          continue
        }
      }
      continue
    }
    if (ctx._missileCollisionChecker) {
      if (ctx._missileCollisionChecker(ix, iy, collideType)) return true
      continue
    }
    if (ctx._collisionWordReader !== null) {
      const word = ctx._collisionWordReader(ix, iy)
      if (word !== undefined && (word & terrainMask) !== 0) return true
      continue
    }
    if (ctx._collisionChecker) {
      if (ctx._collisionChecker(ix, iy)) return true
    }
  }
  return false
}

/**
 * Tests whether sub-tile `(subX, subY)` has any collision bit in `maskBits` set
 * (e.g. `0x0002` = `COLLIDE_VISIBLE` for `D2Client 0x6FB384A5 -> D2Common.#10839` sound LOS occlusion).
 */
export function isSubTileCollisionMaskBlocked(ctx: ClientWorldHostContext, subX: number, subY: number, maskBits: number): boolean {
  if (maskBits === 0) return false
  const ix = toSubTileInt(subX)
  const iy = toSubTileInt(subY)
  let clearBits = 0
  if (ctx._overrideClearBits.size !== 0) {
    clearBits = ctx._overrideClearBits.get(packSubTile(ix, iy)) ?? 0
  }
  const effectiveMask = maskBits & ~clearBits & 0xffff
  if (effectiveMask === 0) return false
  if (ctx._collisionMaskChecker) {
    return ctx._collisionMaskChecker(ix, iy, effectiveMask)
  }
  if (ctx._overrideSetBits.size !== 0) {
    const setBits = ctx._overrideSetBits.get(packSubTile(ix, iy))
    if (setBits !== undefined && (setBits & effectiveMask) !== 0) return true
  }
  if (ctx._collisionChecker && (effectiveMask & 0x0101) !== 0) {
    return ctx._collisionChecker(ix, iy)
  }
  return false
}

/**
 * `D2Common.#10482` (`0x6FD9C9D0`, `COLLISION_CheckMask`): tests whether sub-tile `(subX, subY)` carries
 * any bit in `maskBits` across dynamic collision overrides, per-bit set/clear overrides, and the registered
 * raw collision mask checker.
 */
export function checkCollisionMask0x6FD9C9D0(ctx: ClientWorldHostContext, subX: number, subY: number, maskBits: number): boolean {
  if (maskBits === 0) return false
  const ix = toSubTileInt(subX)
  const iy = toSubTileInt(subY)
  let clearBits = 0
  if (
    ctx._dynamicSubTileCollisionBits.size !== 0 ||
    ctx._overrideSetBits.size !== 0 ||
    ctx._overrideClearBits.size !== 0
  ) {
    const key = packSubTile(ix, iy)
    if (ctx._dynamicSubTileCollisionBits.size !== 0) {
      const dynBits = ctx._dynamicSubTileCollisionBits.get(key)
      if (dynBits !== undefined && (dynBits & maskBits) !== 0) return true
    }
    if (ctx._overrideSetBits.size !== 0) {
      const setBits = ctx._overrideSetBits.get(key)
      if (setBits !== undefined && (setBits & maskBits) !== 0) return true
    }
    if (ctx._overrideClearBits.size !== 0) {
      clearBits = ctx._overrideClearBits.get(key) ?? 0
    }
  }
  const effectiveMask = maskBits & ~clearBits & 0xffff
  if (effectiveMask === 0) return false
  if (ctx._collisionMaskChecker !== null) {
    return ctx._collisionMaskChecker(ix, iy, effectiveMask)
  }
  if (ctx._collisionWordReader !== null) {
    const word = ctx._collisionWordReader(ix, iy)
    if (word !== undefined) return (word & effectiveMask) !== 0
  }
  if ((effectiveMask & 0x01) !== 0 && ctx._collisionChecker !== null && ctx._collisionChecker(ix, iy)) {
    return true
  }
  if ((effectiveMask & 0x04) !== 0 && ctx._missileCollisionChecker !== null && ctx._missileCollisionChecker(ix, iy, 6)) {
    return true
  }
  return false
}
