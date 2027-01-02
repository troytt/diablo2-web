/** Dynamic collision overlays and 1.13c local pathfinding/prediction helpers for `CommandMapper`. */

import {
  COLLIDE_DOOR,
  COLLIDE_MASK_PLAYER_PATH,
  COLLIDE_MISSILE_BARRIER,
  COLLIDE_NO_PATH,
  COLLIDE_OBJECT,
  COLLIDE_VISIBLE,
  type PathUnit,
  toSubTileInt,
} from '../../../common/path/index.ts'
import {
  type D2CommonPathView,
  findPlayerPathD2Common113c,
  type SubTilePoint,
} from '../../../common/path/pathfind.ts'
import { getMonsterPathRecord } from '../../../common/path/units.ts'
import { CANONICAL_113C_OBJECTS } from '../../../common/world/objects-meta.ts'
import { unitTypeToId } from '../../../netproto/index.ts'
import type { LevelView } from '../../map/level-view.ts'
import type { ClientUnit } from '../../world/client-unit.ts'
import type { CommandMapperContext } from './mapper-context.ts'

export function levelViewAt(ctx: CommandMapperContext, sx: number, sy: number): LevelView | null {
  const areas = [...(ctx.world.areaId > 0 ? [ctx.world.areaId] : []), ...ctx.world.getRevealedAreaIds()]
  return (
    (ctx.mapService && areas.length > 0 && (sx !== 0 || sy !== 0) ? ctx.mapService.findLevelViewAtWorldSubTile(sx, sy, areas) : null) ??
    (ctx.world.areaId > 0 ? ctx.automapView?.getLevelView(ctx.world.areaId) : undefined) ??
    ctx.mapService?.getActiveLevelView() ??
    ctx.automapView?.getLevelView() ??
    null
  )
}

// ─── Internal Helpers ────────────────────────────────────────
export function applyDynamicCollisionsToGrid(
  _ctx: CommandMapperContext,
  baseWalkable: Uint8Array,
  subOriginX: number,
  subOriginY: number,
  subWidth: number,
  subHeight: number,
  startX: number,
  startY: number,
  isDuranceL3: boolean,
  objects: readonly ClientUnit[],
  cloneGrid: boolean,
): Uint8Array {
  const bridgeRaised = objects.some(
    (u) => (u.classId === 341 || u.classId === 342) && !u.hidden && !u.dead && u.mode === 2,
  )
  const hasDynamicCollision =
    (isDuranceL3 && bridgeRaised) ||
    objects.some((u) => {
      if (u.hidden || u.dead || (u.x === 0 && u.y === 0)) return false
      if (u.classId === 341 || u.classId === 342) return u.mode === 2
      const meta = u.objectMeta ?? CANONICAL_113C_OBJECTS[u.classId]
      if (!meta || ((meta.subClass ?? 0) & 0x04) !== 0) return false
      const mode = Math.max(0, Math.min(7, Math.floor(u.mode || 0)))
      const hasCollision = ((meta.hasCollisionMask ?? 0) & (1 << mode)) !== 0
      if (meta.isDoor && !hasCollision) return true
      return hasCollision && (meta.sizeX ?? 0) >= 1 && (meta.sizeY ?? 0) >= 1
    })
  if (!hasDynamicCollision) {
    return baseWalkable
  }

  const walkable = cloneGrid ? new Uint8Array(baseWalkable) : baseWalkable
  const setLocalRect = (
    minLX: number,
    maxLX: number,
    minLY: number,
    maxLY: number,
    val: 0 | 1,
  ) => {
    const x0 = Math.max(0, Math.floor(minLX))
    const x1 = Math.min(subWidth - 1, Math.ceil(maxLX))
    const y0 = Math.max(0, Math.floor(minLY))
    const y1 = Math.min(subHeight - 1, Math.ceil(maxLY))
    for (let ly = y0; ly <= y1; ly++) {
      const rowOffset = ly * subWidth
      for (let lx = x0; lx <= x1; lx++) {
        walkable[rowOffset + lx] = val
      }
    }
  }

  // 1. Stamp solid object & closed door footprints (`Objects.txt` `HasCollision[mode] != 0`, `D2Common.dll` `0x6fd81850`)
  for (const obj of objects) {
    if (obj.hidden || obj.dead || (obj.x === 0 && obj.y === 0)) continue
    if (obj.classId === 341 || obj.classId === 342) continue
    const meta = obj.objectMeta ?? CANONICAL_113C_OBJECTS[obj.classId]
    if (!meta || ((meta.subClass ?? 0) & 0x04) !== 0) continue
    const mode = Math.max(0, Math.min(7, Math.floor(obj.mode || 0)))
    const hasCollision = ((meta.hasCollisionMask ?? 0) & (1 << mode)) !== 0
    if (!hasCollision) continue
    const sizeX = meta.sizeX ?? 0
    const sizeY = meta.sizeY ?? 0
    if (sizeX >= 1 && sizeY >= 1) {
      const minWX = toSubTileInt(obj.x) - (sizeX >>> 1)
      const minWY = toSubTileInt(obj.y) - (sizeY >>> 1)
      setLocalRect(minWX - subOriginX, minWX + sizeX - 1 - subOriginX, minWY - subOriginY, minWY + sizeY - 1 - subOriginY, 0)
    }
  }

  // 2. Open MephistoBridge / HellGate (`mode === 2` only) and open doors (`HasCollision[mode] === 0`, exact `sizeX × sizeY`)
  if (isDuranceL3 && bridgeRaised) {
    setLocalRect(103, 120, 66, 74, 1)
  }
  for (const obj of objects) {
    if (obj.hidden || obj.dead || (obj.x === 0 && obj.y === 0)) continue
    const meta = obj.objectMeta ?? CANONICAL_113C_OBJECTS[obj.classId]
    const mode = Math.max(0, Math.min(7, Math.floor(obj.mode || 0)))
    const hasCollision = ((meta?.hasCollisionMask ?? 0) & (1 << mode)) !== 0
    if ((obj.classId === 341 || obj.classId === 342) && obj.mode === 2) {
      const halfX = Math.max(3, Math.ceil((meta?.sizeX ?? 11) / 2) + 1)
      const halfY = Math.max(2, Math.ceil((meta?.sizeY ?? 5) / 2) + 1)
      const cx = toSubTileInt(obj.x) - subOriginX
      const cy = toSubTileInt(obj.y) - subOriginY
      setLocalRect(cx - halfX, cx + halfX, cy - halfY, cy + halfY, 1)
    } else if (meta?.isDoor && !hasCollision) {
      const sizeX = meta.sizeX ?? 0
      const sizeY = meta.sizeY ?? 0
      if (sizeX >= 1 && sizeY >= 1) {
        const minWX = toSubTileInt(obj.x) - (sizeX >>> 1)
        const minWY = toSubTileInt(obj.y) - (sizeY >>> 1)
        setLocalRect(minWX - subOriginX, minWX + sizeX - 1 - subOriginX, minWY - subOriginY, minWY + sizeY - 1 - subOriginY, 1)
      }
    }
  }

  // Keep the player's current subtile walkable if it was walkable in static DS1
  const startLX = startX - subOriginX
  const startLY = startY - subOriginY
  if (startLX >= 0 && startLY >= 0 && startLX < subWidth && startLY < subHeight) {
    const startIdx = startLY * subWidth + startLX
    if (baseWalkable[startIdx] === 1) {
      walkable[startIdx] = 1
    }
  }
  return walkable
}

function applyDynamicCollisionsToPathView(
  ctx: CommandMapperContext,
  view: LevelView,
  startX: number,
  startY: number,
  objects: readonly ClientUnit[],
  monsters: readonly ClientUnit[],
  targetUnit?: ClientUnit,
): D2CommonPathView {
  const subOriginX = view.subOriginX ?? 0
  const subOriginY = view.subOriginY ?? 0
  const subWidth = view.subWidth
  const subHeight = view.subHeight
  const isDuranceL3 = view.levelId === 102 || ctx.world.areaId === 102
  const rawColl =
    view.collision ??
    (view as { readonly collisionMask?: Uint16Array | undefined }).collisionMask ??
    view.collisionMasks
  const bridgeRaised = objects.some(
    (u) => (u.classId === 341 || u.classId === 342) && !u.hidden && !u.dead && u.mode === 2,
  )
  const hasObjects =
    (isDuranceL3 && bridgeRaised) ||
    objects.some((u) => !u.hidden && !u.dead && (u.x !== 0 || u.y !== 0))
  const hasMonsters = monsters.some(
    (m) => !m.hidden && !m.dead && m.mode !== 0 && m.mode !== 12 && (m.x !== 0 || m.y !== 0),
  )
  if (!hasObjects && !hasMonsters) {
    return view
  }
  const total = subWidth * subHeight
  const collision = new Uint16Array(total)
  if (rawColl && rawColl.length >= total) {
    collision.set(rawColl.subarray(0, total))
  } else {
    for (let i = 0; i < total; i += 1) {
      collision[i] = view.walkable[i] === 1 ? 0 : COLLIDE_MASK_PLAYER_PATH
    }
  }
  const orRect = (minLX: number, maxLX: number, minLY: number, maxLY: number, bits: number): void => {
    const x0 = Math.max(0, minLX)
    const x1 = Math.min(subWidth - 1, maxLX)
    const y0 = Math.max(0, minLY)
    const y1 = Math.min(subHeight - 1, maxLY)
    for (let ly = y0; ly <= y1; ly += 1) {
      const row = ly * subWidth
      for (let lx = x0; lx <= x1; lx += 1) {
        collision[row + lx] = (collision[row + lx]! | bits) & 0xffff
      }
    }
  }
  const clearRect = (minLX: number, maxLX: number, minLY: number, maxLY: number, bits: number): void => {
    const x0 = Math.max(0, minLX)
    const x1 = Math.min(subWidth - 1, maxLX)
    const y0 = Math.max(0, minLY)
    const y1 = Math.min(subHeight - 1, maxLY)
    const keep = ~bits & 0xffff
    for (let ly = y0; ly <= y1; ly += 1) {
      const row = ly * subWidth
      for (let lx = x0; lx <= x1; lx += 1) {
        collision[row + lx] = collision[row + lx]! & keep
      }
    }
  }
  for (const obj of objects) {
    if (obj.hidden || obj.dead || (obj.x === 0 && obj.y === 0)) continue
    const meta = obj.objectMeta ?? CANONICAL_113C_OBJECTS[obj.classId]
    if (!meta || ((meta.subClass ?? 0) & 0x04) !== 0) continue
    const mode = Math.max(0, Math.min(7, Math.floor(obj.mode || 0)))
    const hasCollision = ((meta.hasCollisionMask ?? 0) & (1 << mode)) !== 0
    if (obj.classId === 341 || obj.classId === 342) {
      if (obj.mode === 2) {
        const halfX = Math.max(3, Math.ceil((meta.sizeX ?? 11) / 2) + 1)
        const halfY = Math.max(2, Math.ceil((meta.sizeY ?? 5) / 2) + 1)
        const cx = toSubTileInt(obj.x) - subOriginX
        const cy = toSubTileInt(obj.y) - subOriginY
        clearRect(cx - halfX, cx + halfX, cy - halfY, cy + halfY, 0x0c0f)
      }
      continue
    }
    const sizeX = meta.sizeX ?? 0
    const sizeY = meta.sizeY ?? 0
    if (sizeX < 1 || sizeY < 1) continue
    const minLX = toSubTileInt(obj.x) - (sizeX >>> 1) - subOriginX
    const maxLX = minLX + sizeX - 1
    const minLY = toSubTileInt(obj.y) - (sizeY >>> 1) - subOriginY
    const maxLY = minLY + sizeY - 1
    const isDoor = meta.isDoor === true
    const blocksVis = meta.blocksVis === true
    const blockMissile = meta.blockMissile === true || (isDoor && blocksVis)
    const objMask =
      (isDoor ? COLLIDE_DOOR : COLLIDE_OBJECT) |
      (blocksVis ? COLLIDE_VISIBLE : 0) |
      (blockMissile ? COLLIDE_MISSILE_BARRIER : 0)
    if (hasCollision) {
      orRect(minLX, maxLX, minLY, maxLY, objMask)
    } else if (isDoor) {
      clearRect(minLX, maxLX, minLY, maxLY, objMask)
    }
  }
  if (isDuranceL3 && bridgeRaised) {
    clearRect(103, 120, 66, 74, 0x0c0f)
  }
  for (const mon of monsters) {
    if (mon.hidden || mon.dead || mon.mode === 0 || mon.mode === 12) continue
    if (mon.x === 0 && mon.y === 0) continue
    if (targetUnit && targetUnit.unitType === 'monster' && targetUnit.id === mon.id) continue
    if (
      Number.isInteger(mon.classId) &&
      mon.classId >= 0 &&
      mon.classId < 734 &&
      getMonsterPathRecord(mon.classId).baseId === 38
    ) {
      continue
    }
    const mx = toSubTileInt(mon.x) - subOriginX
    const my = toSubTileInt(mon.y) - subOriginY
    if (mx < -1 || my < -1 || mx > subWidth || my > subHeight) continue
    const sz = ctx.world.getUnitSizeX(mon)
    if (sz >= 3) {
      orRect(mx - 1, mx + 1, my, my, COLLIDE_NO_PATH)
      orRect(mx, mx, my - 1, my + 1, COLLIDE_NO_PATH)
    } else {
      orRect(mx, mx, my, my, COLLIDE_NO_PATH)
    }
  }
  const startLX = startX - subOriginX
  const startLY = startY - subOriginY
  if (startLX >= 0 && startLY >= 0 && startLX < subWidth && startLY < subHeight) {
    const startIdx = startLY * subWidth + startLX
    const baseWord = rawColl && rawColl.length >= total
      ? (rawColl[startIdx]! & COLLIDE_MASK_PLAYER_PATH)
      : (view.walkable[startIdx] === 1 ? 0 : COLLIDE_MASK_PLAYER_PATH)
    if (baseWord === 0) {
      collision[startIdx] = 0
    }
  }
  const walkable = new Uint8Array(total)
  for (let i = 0; i < total; i += 1) {
    walkable[i] = (collision[i]! & COLLIDE_MASK_PLAYER_PATH) === 0 ? 1 : 0
  }
  return { ...view, collision, walkable }
}

/**
 * Pure local path computation (no mutation to `this.predictor` or `this.lastPath`).
 * Call {@link commitLocalPath} once the corresponding outbound command is accepted.
 */
export function computeLocalPath(
  ctx: CommandMapperContext,
  targetX: number,
  targetY: number,
  _isRunning: boolean,
  targetUnit?: ClientUnit,
): readonly SubTilePoint[] {
  if (ctx.isWorldPaused?.() === true) {
    return []
  }
  const snap = ctx.predictor?.getSnapshot()
  const sx = toSubTileInt(snap && (snap.logicalX !== 0 || snap.logicalY !== 0) ? snap.logicalX : ctx.world.self.x)
  const sy = toSubTileInt(snap && (snap.logicalX !== 0 || snap.logicalY !== 0) ? snap.logicalY : ctx.world.self.y)
  const candidateAreas = [
    ...(ctx.world.areaId > 0 ? [ctx.world.areaId] : []),
    ...ctx.world.getRevealedAreaIds(),
  ]
  const levelView =
    (ctx.mapService && candidateAreas.length > 0 && (sx !== 0 || sy !== 0)
      ? ctx.mapService.findLevelViewAtWorldSubTile(sx, sy, candidateAreas)
      : null) ??
    (ctx.world.areaId > 0 ? ctx.automapView?.getLevelView(ctx.world.areaId) : undefined) ??
    ctx.mapService?.getActiveLevelView() ??
    ctx.automapView?.getLevelView() ??
    null

  if (!levelView || levelView.walkable.length === 0) {
    return []
  }
  const ox = levelView.subOriginX ?? 0
  const oy = levelView.subOriginY ?? 0
  const startInBounds =
    sx >= ox &&
    sy >= oy &&
    sx < ox + levelView.subWidth &&
    sy < oy + levelView.subHeight
  if (!startInBounds) {
    return []
  }
  const inBounds =
    targetX >= ox &&
    targetY >= oy &&
    targetX < ox + levelView.subWidth &&
    targetY < oy + levelView.subHeight

  const objects = ctx.world.getUnitsByType ? ctx.world.getUnitsByType(2) : []
  const monsters = ctx.world.getUnitsByType ? ctx.world.getUnitsByType(1) : []
  const effectiveView = applyDynamicCollisionsToPathView(ctx, 
    levelView,
    sx,
    sy,
    objects,
    monsters,
    targetUnit,
  )
  const pathTarget: PathUnit | null =
    targetUnit && typeof ctx.world.resolvePathUnitForNpcMotion === 'function'
      ? ctx.world.resolvePathUnitForNpcMotion(unitTypeToId(targetUnit.unitType), targetUnit.id)
      : null

  let bestPath: readonly SubTilePoint[] = []
  if (inBounds) {
    const pathResult = findPlayerPathD2Common113c(
      effectiveView,
      sx,
      sy,
      targetX,
      targetY,
      [],
      pathTarget,
    )
    const endPt = pathResult.path[pathResult.path.length - 1]
    const targetIdx = (toSubTileInt(targetY) - oy) * levelView.subWidth + (toSubTileInt(targetX) - ox)
    const targetStampedSolid =
      effectiveView !== levelView &&
      effectiveView.walkable[targetIdx] === 0 &&
      levelView.walkable[targetIdx] === 1
    if (
      pathResult.path.length > 0 &&
      pathResult.reachedGoal &&
      endPt &&
      (targetStampedSolid ||
        (Math.abs(endPt.x - pathResult.finalTarget.x) <= 1 &&
          Math.abs(endPt.y - pathResult.finalTarget.y) <= 1))
    ) {
      return pathResult.path
    }
    if (pathResult.path.length > 0) {
      bestPath = pathResult.path
    }
  }

  const rawExtraViews: LevelView[] = []
  if (ctx.mapService) {
    if (typeof ctx.mapService.getConnectedLevelViews === 'function' && levelView.areaId > 0) {
      try {
        for (const nv of ctx.mapService.getConnectedLevelViews(
          levelView.areaId,
          candidateAreas,
        )) {
          if (nv !== levelView && nv.walkable.length > 0 && !rawExtraViews.includes(nv)) {
            rawExtraViews.push(nv)
          }
        }
      } catch {
        // Ignore in partial mocks
      }
    }
    if (typeof ctx.mapService.findAllLevelViewsAtWorldSubTile === 'function') {
      for (const nv of ctx.mapService.findAllLevelViewsAtWorldSubTile(
        targetX,
        targetY,
        candidateAreas,
      )) {
        if (nv !== levelView && nv.walkable.length > 0 && !rawExtraViews.includes(nv)) {
          rawExtraViews.push(nv)
        }
      }
    } else if (typeof ctx.mapService.findLevelViewAtWorldSubTile === 'function') {
      const targetView = ctx.mapService.findLevelViewAtWorldSubTile(
        targetX,
        targetY,
        candidateAreas,
      )
      if (
        targetView &&
        targetView !== levelView &&
        targetView.walkable.length > 0 &&
        !rawExtraViews.includes(targetView)
      ) {
        rawExtraViews.push(targetView)
      }
    }
  }

  if (rawExtraViews.length > 0 && Math.hypot(targetX - sx, targetY - sy) <= 300) {
    const extraViews = rawExtraViews.map((nv) =>
      applyDynamicCollisionsToPathView(ctx, nv, sx, sy, objects, monsters, targetUnit),
    )
    const crossPath = findPlayerPathD2Common113c(
      effectiveView,
      sx,
      sy,
      targetX,
      targetY,
      extraViews,
      pathTarget,
    )
    if (
      crossPath.path.length > 0 &&
      (!inBounds || bestPath.length === 0 || crossPath.reachedGoal)
    ) {
      return crossPath.path
    }
  }

  return bestPath
}

export function commitLocalPath(
  ctx: CommandMapperContext,
  path: readonly SubTilePoint[],
  isRunning: boolean,
): readonly SubTilePoint[] {
  if (ctx.isWorldPaused?.() === true) {
    ctx.lastPath = []
    ctx.predictor?.stop()
    return ctx.lastPath
  }
  ctx.lastPath = path
  if (!ctx.predictor) {
    return ctx.lastPath
  }
  const self = ctx.world.self
  const hasSelfStamina =
    self.maxStamina > 0 || self.stats?.has(10) || self.stats?.has(11)
  if (hasSelfStamina) {
    ctx.predictor.setStaminaExhausted(self.stamina <= 0)
  } else if (ctx.hudManager.maxStamina > 0) {
    ctx.predictor.setStaminaExhausted(ctx.hudManager.stamina <= 0)
  }
  const effRun = isRunning && !ctx.isStaminaExhausted()
  ctx.predictor.setPath(path, effRun)
  return ctx.lastPath
}

export function startLocalPathPrediction(
  ctx: CommandMapperContext,
  targetX: number,
  targetY: number,
  isRunning: boolean,
  targetUnit?: ClientUnit,
): readonly SubTilePoint[] {
  const path = ctx.computeLocalPath(targetX, targetY, isRunning, targetUnit)
  return commitLocalPath(ctx, path, isRunning)
}
