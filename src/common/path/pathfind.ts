/**
 * 8-Directional Sub-Tile A* Pathfinding & Bresenham LOS String-Pulling
 * (`src/common/path/pathfind.ts`, Feature F12; shared by the client predictor and the server
 * `GameInstance` player movement, issue #1329).
 *
 * Operates on `LevelView` (or any `{ subWidth, subHeight, walkable, subOriginX?, subOriginY? }`
 * grid) in either level-local sub-tile coordinates or D2 world sub-tile coordinates.
 *
 * Guarantees:
 *   - 8-directional A* with octile heuristic (`cost = 1.0` cardinal, `Math.SQRT2` diagonal)
 *   - Strict corner-cutting prevention: diagonal transitions `(x, y) -> (x+dx, y+dy)`
 *     require both `(x+dx, y)` and `(x, y+dy)` to be walkable
 *   - Supercover Bresenham LOS raycasting (`hasLineOfSightLocal`, `hasLineOfSightWorld`)
 *     and greedy string-pulling (`smoothPathLocal`) to produce natural straight-line
 *     waypoint segments matching D2 client movement
 *   - Nearest-walkable fallback when the target sub-tile itself is blocked.
 */

import { toSubTileInt } from './direction.ts'
import {
  COLLIDE_BLANK,
  COLLIDE_MASK_INVALID,
  COLLIDE_MASK_PLAYER_PATH,
  COLLIDE_OBJECT,
  COLLIDE_PLAYER,
  COLLIDE_WALL,
  COLLISION_RayTrace113c,
} from './collision.ts'
import {
  buildAdjacentRoomLists,
  D2Common_10142,
  sub_6FDAB610,
} from './path-compute.ts'
import {
  D2Common_11281_CollisionPatternFromSize,
  D2COMMON_10170_PathSetTargetPos,
  PATH_AddCollisionFootprintForUnit,
  PATH_AllocDynamicPath,
  PATH_SetTargetUnit,
  PATH_SetType,
  PATH_UpdateClientCoords,
  UNITROOM_AddUnitToRoom,
} from './path.ts'
import {
  ASTAR_HEURISTIC,
  DIRECTION_TO_OFFSET_A,
  PREPARE_TARGET_DIRECTIONS,
  SNAP_TO_CARDINAL,
  TOWARD_DIRECTIONS,
} from './tables.ts'
import {
  DynamicPath,
  PATH_UNKNOWN_FLAG_0x00010,
  PATHTYPE_STRAIGHT,
  type PathCollisionGrid,
  type PathRoom,
  type PathUnit,
  toFP16Center,
  UNIT_OBJECT,
  UNIT_PLAYER,
} from './types.ts'
import { UNITS_GetUnitSizeX } from './units.ts'

export interface SubTileWalkabilityGrid {
  readonly subWidth: number
  readonly subHeight: number
  readonly walkable: Uint8Array
  readonly subOriginX?: number
  readonly subOriginY?: number
}

export interface SubTilePoint {
  readonly x: number
  readonly y: number
}

export interface PathfindOptions {
  /** Maximum A* nodes expanded before terminating (default: 16384). */
  readonly maxExpandedNodes?: number
  /** Whether to apply Bresenham supercover LOS string-pulling (default: true). */
  readonly smooth?: boolean
  /**
   * If the goal sub-tile is blocked, search up to `nearestTargetRadius` sub-tiles
   * around the goal for the closest walkable sub-tile (default: 10).
   */
  readonly nearestTargetRadius?: number
  /**
   * If the goal is unreachable within `maxExpandedNodes`, return the path to the
   * expanded node closest to the goal (default: true).
   */
  readonly allowPartial?: boolean
  /**
   * Override the straight-line-blocked A* fallback distance squared (default
   * `MAX_ASTAR_OBSTACLE_DISTANCE_SQ` = 18^2). Town interaction clicks pass a
   * wider budget so a blocked ray can still detour (#1318).
   */
  readonly maxAstarObstacleDistanceSq?: number
  /**
   * 1.13c unit collision size (`D2Common.UNITS_GetUnitSizeX` `0x6FD80F80` /
   * `COLLISION_CheckAnyCollisionWithAdjacentCells` `0x6FD9C140`):
   * - `1` (default): single sub-tile `(x, y)` check
   * - `2` (player `dwUnitSize = 2`, pattern 1): 5-cell `"+"` cross
   *   `(x, y), (x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)`
   */
  readonly unitSize?: 1 | 2 | undefined
}

export interface PathfindResult {
  /** Waypoints from start (index 0) to goal/end (last index). Empty if start is invalid. */
  readonly path: readonly SubTilePoint[]
  /** Raw un-smoothed A* sub-tile steps from start to goal/end. */
  readonly rawPath: readonly SubTilePoint[]
  /** True if the exact requested goal (or resolved walkable target) was reached. */
  readonly reachedGoal: boolean
  /** Number of A* nodes expanded. */
  readonly expandedNodes: number
}

/** Maximum path length in 1.13c (D2Common/src/Path/PathMisc.cpp, MAXPATHLEN = 78). */
export const MAXPATHLEN = 78
/** Maximum straight-line coordinate delta allowed in PATHTYPE_STRAIGHT (100 sub-tiles). */
export const MAX_STRAIGHT_DISTANCE_DELTA = 100
/** Maximum Euclidean distance squared (18^2 = 324) to invoke local A* when straight line is blocked. */
export const MAX_ASTAR_OBSTACLE_DISTANCE_SQ = 324
/**
 * Town interaction detour budget (64^2 = 4096). Vanilla's 18-sub-tile cap is
 * measured from the *current* position, so after walking to a wall the player
 * can end up >18 sub-tiles from a waypoint/NPC and every retry stops at the
 * same obstacle. Town areas use the wider budget for local detours (#1318).
 */
export const TOWN_ASTAR_OBSTACLE_DISTANCE_SQ = 64 * 64
/** 1.13c D2Collision.h ground walk collision mask (COLLIDE_WALL | COLLIDE_NOPLAYER | COLLIDE_OBJECT | COLLIDE_DOOR | COLLIDE_NO_PATH). */
export const COLLIDE_MASK_WALK = 0x1c09

const SQRT2 = Math.SQRT2
const OCTILE_DIAG_DIFF = SQRT2 - 1

const DIRS_8: readonly { readonly dx: number; readonly dy: number; readonly cost: number }[] = [
  { dx: 1, dy: 0, cost: 1 },
  { dx: -1, dy: 0, cost: 1 },
  { dx: 0, dy: 1, cost: 1 },
  { dx: 0, dy: -1, cost: 1 },
  { dx: 1, dy: 1, cost: SQRT2 },
  { dx: 1, dy: -1, cost: SQRT2 },
  { dx: -1, dy: 1, cost: SQRT2 },
  { dx: -1, dy: -1, cost: SQRT2 },
]

function octileHeuristic(x0: number, y0: number, x1: number, y1: number): number {
  const dx = Math.abs(x1 - x0)
  const dy = Math.abs(y1 - y0)
  return dx > dy ? dx + OCTILE_DIAG_DIFF * dy : dy + OCTILE_DIAG_DIFF * dx
}

export function isCellWalkableLocal(grid: SubTileWalkabilityGrid, x: number, y: number): boolean {
  const sx = Math.floor(x)
  const sy = Math.floor(y)
  if (sx < 0 || sy < 0 || sx >= grid.subWidth || sy >= grid.subHeight) return false
  return grid.walkable[sy * grid.subWidth + sx] === 1
}

/**
 * 1.13c unit footprint walkability check (`COLLISION_CheckAnyCollisionWithPattern` `0x6FD9CE90` /
 * `COLLISION_CheckAnyCollisionWithAdjacentCells` `0x6FD9C140`).
 * For `unitSize === 2` (player `dwUnitSize = 2`), checks the 5-cell `"+"` cross centered at `(x, y)`.
 */
export function isUnitWalkableLocal(
  grid: SubTileWalkabilityGrid,
  x: number,
  y: number,
  unitSize: 1 | 2 = 1,
): boolean {
  if (!isCellWalkableLocal(grid, x, y)) return false
  if (unitSize === 2) {
    return (
      isCellWalkableLocal(grid, x - 1, y) &&
      isCellWalkableLocal(grid, x + 1, y) &&
      isCellWalkableLocal(grid, x, y - 1) &&
      isCellWalkableLocal(grid, x, y + 1)
    )
  }
  return true
}

/**
 * Diagonal step check from `(cx, cy)` to `(cx + stepX, cy + stepY)`.
 * - Both cardinal neighbors `(cx + stepX, cy)` and `(cx, cy + stepY)` must be walkable cells
 *   so units never pinch through a diagonal corner between two touching wall cells.
 * - For `unitSize = 2` (1.13c `nCollisionPattern = 1`, `COLLISION_CheckAnyCollisionWithAdjacentCells`
 *   `0x6FD9C140`), `isUnitWalkableLocal(grid, cx + stepX, cy + stepY, 2)` checks the 5-cell `"+"` cross
 *   at the destination `(cx + stepX, cy + stepY)`, which already includes both cardinal corners
 *   `(cx + stepX, cy)` and `(cx, cy + stepY)`. 1.13c `astarExploreChildren` (`0x6FDCB3C0`),
 *   `idastarVisitNodes` (`0x6FDC08F0`), `sub_6FDAA880` (`0x6FDB71B0`), and `PATH_RayTrace` (`0x6FDB6C20`)
 *   never require a second 5-cell `"+"` cross centered on `(cx + stepX, cy)` or `(cx, cy + stepY)`.
 */
function canStepDiagonalLocal(
  grid: SubTileWalkabilityGrid,
  cx: number,
  cy: number,
  stepX: number,
  stepY: number,
  unitSize: 1 | 2,
): boolean {
  // 1.13c `astarExploreChildren` (`0x6FDCB3C0`) checks `COLLISION_CheckMaskWithPattern` (`0x6FD9CE90`)
  // at the destination cell only: for `unitSize === 1` (`nCollisionPattern = 0`), no orthogonal corner
  // cells are checked; for `unitSize === 2` (`nCollisionPattern = 1`), the 5-cell "+" cross at
  // `(cx + stepX, cy + stepY)` includes both `(cx + stepX, cy)` and `(cx, cy + stepY)` (#1696).
  if (unitSize === 1) return true
  return (
    isCellWalkableLocal(grid, cx + stepX, cy) &&
    isCellWalkableLocal(grid, cx, cy + stepY)
  )
}

/**
 * Supercover Bresenham line-of-sight check on local sub-tiles.
 * Checks every sub-tile touched by the line segment `(x0, y0) -> (x1, y1)`,
 * including both adjacent cells on diagonal crossings so smoothed paths never
 * clip through diagonal wall corners.
 */
export function hasLineOfSightLocal(
  grid: SubTileWalkabilityGrid,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  unitSize: 1 | 2 = 1,
): boolean {
  let cx = Math.floor(x0)
  let cy = Math.floor(y0)
  const tx = Math.floor(x1)
  const ty = Math.floor(y1)

  if (!isCellWalkableLocal(grid, cx, cy) || !isUnitWalkableLocal(grid, tx, ty, unitSize)) {
    return false
  }
  if (cx === tx && cy === ty) return true

  const dx = Math.abs(tx - cx)
  const dy = Math.abs(ty - cy)
  const stepX = cx < tx ? 1 : -1
  const stepY = cy < ty ? 1 : -1

  let err = dx - dy
  const n = dx + dy

  for (let i = 0; i < n; i++) {
    const e2 = err * 2
    const moveX = e2 > -dy
    const moveY = e2 < dx

    if (moveX && moveY) {
      // Diagonal transition: prevent corner clipping
      if (
        !isCellWalkableLocal(grid, cx + stepX, cy) ||
        !isCellWalkableLocal(grid, cx, cy + stepY)
      ) {
        return false
      }
      cx += stepX
      cy += stepY
      err -= dy
      err += dx
      // Moving both advances 2 Manhattan steps
      i++
    } else if (moveX) {
      cx += stepX
      err -= dy
    } else if (moveY) {
      cy += stepY
      err += dx
    }

    if (!isUnitWalkableLocal(grid, cx, cy, unitSize)) {
      return false
    }
    if (cx === tx && cy === ty) {
      return true
    }
  }

  return isUnitWalkableLocal(grid, tx, ty, unitSize)
}

/**
 * Trace a straight supercover Bresenham ray from (x0, y0) toward (x1, y1).
 * Returns the sequence of walked sub-tiles up to the first obstacle or the target.
 */
export function traceStraightRayLocal(
  grid: SubTileWalkabilityGrid,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  unitSize: 1 | 2 = 1,
): { readonly points: SubTilePoint[]; readonly blocked: boolean } {
  let cx = Math.floor(x0)
  let cy = Math.floor(y0)
  const tx = Math.floor(x1)
  const ty = Math.floor(y1)

  if (!isCellWalkableLocal(grid, cx, cy)) {
    return { points: [], blocked: true }
  }
  const points: SubTilePoint[] = [{ x: cx, y: cy }]
  if (cx === tx && cy === ty) {
    return { points, blocked: false }
  }

  const dx = Math.abs(tx - cx)
  const dy = Math.abs(ty - cy)
  const stepX = cx < tx ? 1 : -1
  const stepY = cy < ty ? 1 : -1

  let err = dx - dy
  const n = dx + dy

  for (let i = 0; i < n; i++) {
    const e2 = err * 2
    const moveX = e2 > -dy
    const moveY = e2 < dx

    let nextX = cx
    let nextY = cy

    if (moveX && moveY) {
      // Diagonal transition: prevent corner clipping
      if (!canStepDiagonalLocal(grid, cx, cy, stepX, stepY, unitSize)) {
        return { points, blocked: true }
      }
      nextX += stepX
      nextY += stepY
      err -= dy
      err += dx
      i++
    } else if (moveX) {
      nextX += stepX
      err -= dy
    } else if (moveY) {
      nextY += stepY
      err += dx
    }

    if (!isUnitWalkableLocal(grid, nextX, nextY, unitSize)) {
      return { points, blocked: true }
    }

    cx = nextX
    cy = nextY
    points.push({ x: cx, y: cy })
    if (cx === tx && cy === ty) {
      return { points, blocked: false }
    }
  }

  return { points, blocked: !isUnitWalkableLocal(grid, tx, ty, unitSize) }
}

/**
 * 1.13c `PATH_Toward_6FDAA9F0` (`0x6FDB78B0`) + `sub_6FDAA880` (`0x6FDB71B0`) wall-sliding
 * continuation after `traceStraightRayLocal` hits an obstacle:
 * Starting from the last walkable sub-tile of `rayPoints`, advances up to `MAXPATHLEN` (78) steps
 * by testing the 3 candidate directions `TOWARD_DIRECTIONS[sub_6FDAB610(cur, target) * 3 + 0..2]`
 * (`0x6FDDC320`, primary direction toward target and ±45° adjacent directions), stopping if all 3
 * directions collide or if the chosen direction is a 180-degree reversal (`((dir - 4) & 7) === prevDir`).
 */
export function traceTowardLocal(
  grid: SubTileWalkabilityGrid,
  rayPoints: readonly SubTilePoint[],
  x1: number,
  y1: number,
  unitSize: 1 | 2 = 1,
): { readonly points: SubTilePoint[]; readonly reachedGoal: boolean } {
  if (rayPoints.length === 0) {
    return { points: [], reachedGoal: false }
  }
  const points: SubTilePoint[] = rayPoints.slice(0, MAXPATHLEN)
  const last = points[points.length - 1]!
  let cx = last.x
  let cy = last.y
  const tx = Math.floor(x1)
  const ty = Math.floor(y1)

  let prevDir = 255
  while (points.length < MAXPATHLEN && (cx !== tx || cy !== ty)) {
    const base = sub_6FDAB610(cx, cy, tx, ty) * 3
    let chosenDir = -1
    for (let k = 0; k < 3; k++) {
      const d = TOWARD_DIRECTIONS[base + k]! & 7
      const odx = DIRECTION_TO_OFFSET_A[d * 2]!
      const ody = DIRECTION_TO_OFFSET_A[d * 2 + 1]!
      const nx = cx + odx
      const ny = cy + ody
      if (!isUnitWalkableLocal(grid, nx, ny, unitSize)) continue
      if (odx !== 0 && ody !== 0 && !canStepDiagonalLocal(grid, cx, cy, odx, ody, unitSize)) {
        continue
      }
      chosenDir = d
      break
    }
    if (chosenDir === -1 || ((chosenDir - 4) & 7) === prevDir) {
      break
    }
    cx += DIRECTION_TO_OFFSET_A[chosenDir * 2]!
    cy += DIRECTION_TO_OFFSET_A[chosenDir * 2 + 1]!
    points.push({ x: cx, y: cy })
    prevDir = chosenDir
  }

  const adx = Math.abs(cx - tx)
  const ady = Math.abs(cy - ty)
  const rawH = adx < 8 && ady < 8 ? ASTAR_HEURISTIC[adx + 8 * ady]! : -2
  const heuristicDist =
    rawH !== -2 ? (rawH >= 0 ? rawH + 1 : 0) : adx <= ady ? adx + 2 * ady : ady + 2 * adx
  return { points, reachedGoal: heuristicDist <= 1 && points.length > 1 }
}

/**
 * 1.13c `PATH_PreparePathTargetForPathUpdate` (`0x6FD85E00`) +
 * `PATH_FindValidTargetCoordsByMovingOrthogonally` (`0x6FD85D40`) on `SubTileWalkabilityGrid`.
 *
 * When `(targetX, targetY)` is blocked for `unitSize`:
 * 1. Walks 3 candidate directions (`p0`, `p1`, `p2`) from `target` toward `start` using
 *    `PREPARE_TARGET_DIRECTIONS[sub_6FDAB610(target, start) * 3]` (`0x6FDDC450`), updating
 *    `d0` from `p0 -> start` each step until a collision-free sub-tile on the near side of the
 *    obstacle is found (or `p0` reaches `start`, returning `null`).
 * 2. If the first collision-free candidate equals `start`, returns `null` (0 path points).
 * 3. For `unitSize === 2` (`UNIT_PLAYER`), applies `PATH_FindValidTargetCoordsByMovingOrthogonally`
 *    (`0x6FD85D40`): when `|dx| < 5 && |dy| < 5 && (dx !== 0 || dy !== 0)`, steps outward along
 *    `SNAP_TO_CARDINAL` (`0x6FDE4338`) up to Chebyshev distance 5 while collision-free.
 */
export function preparePathTargetLocal(
  grid: SubTileWalkabilityGrid,
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  unitSize: 1 | 2 = 2,
): SubTilePoint | null {
  const sx = Math.floor(startX)
  const sy = Math.floor(startY)
  const tx = Math.floor(targetX)
  const ty = Math.floor(targetY)

  if (isUnitWalkableLocal(grid, tx, ty, unitSize)) {
    return { x: tx, y: ty }
  }

  let p0x = tx
  let p0y = ty
  let p1x = tx
  let p1y = ty
  let p2x = tx
  let p2y = ty

  const base = sub_6FDAB610(tx, ty, sx, sy) * 3
  let d0 = PREPARE_TARGET_DIRECTIONS[base]!
  const d1 = PREPARE_TARGET_DIRECTIONS[base + 1]!
  const d2 = PREPARE_TARGET_DIRECTIONS[base + 2]!

  const maxSteps = Math.abs(tx - sx) + Math.abs(ty - sy) + 8
  for (let step = 0; step < maxSteps; step++) {
    if (p0x === sx && p0y === sy) {
      return null
    }

    let chosenX = -1
    let chosenY = -1

    p0x += DIRECTION_TO_OFFSET_A[(d0 & 7) * 2]!
    p0y += DIRECTION_TO_OFFSET_A[(d0 & 7) * 2 + 1]!
    if (isUnitWalkableLocal(grid, p0x, p0y, unitSize)) {
      chosenX = p0x
      chosenY = p0y
    } else {
      p1x += DIRECTION_TO_OFFSET_A[(d1 & 7) * 2]!
      p1y += DIRECTION_TO_OFFSET_A[(d1 & 7) * 2 + 1]!
      if (isUnitWalkableLocal(grid, p1x, p1y, unitSize)) {
        chosenX = p1x
        chosenY = p1y
      } else if (d2 !== 255) {
        p2x += DIRECTION_TO_OFFSET_A[(d2 & 7) * 2]!
        p2y += DIRECTION_TO_OFFSET_A[(d2 & 7) * 2 + 1]!
        if (isUnitWalkableLocal(grid, p2x, p2y, unitSize)) {
          chosenX = p2x
          chosenY = p2y
        }
      }
    }

    if (chosenX !== -1) {
      if (chosenX === sx && chosenY === sy) {
        return null
      }
      if (unitSize === 2) {
        const nDeltaX = chosenX - sx
        const nDeltaY = chosenY - sy
        const nAbsDeltaX = Math.abs(nDeltaX)
        const nAbsDeltaY = Math.abs(nDeltaY)
        if (nAbsDeltaX < 5 && nAbsDeltaY < 5 && (nDeltaX !== 0 || nDeltaY !== 0)) {
          const nRemappedX = nDeltaX + 4
          const nRemappedY = nDeltaY + 4
          const nOffsetX = SNAP_TO_CARDINAL[nRemappedY * 9 + nRemappedX]!
          const nOffsetY = SNAP_TO_CARDINAL[nRemappedX * 9 + nRemappedY]!
          let nChebyshevDistance = Math.max(nAbsDeltaX, nAbsDeltaY)
          let cx = chosenX
          let cy = chosenY
          while (nChebyshevDistance < 5) {
            cx += nOffsetX
            cy += nOffsetY
            if (!isUnitWalkableLocal(grid, cx, cy, unitSize)) {
              break
            }
            nChebyshevDistance++
            chosenX = cx
            chosenY = cy
          }
        }
      }
      return { x: chosenX, y: chosenY }
    }

    d0 = PREPARE_TARGET_DIRECTIONS[sub_6FDAB610(p0x, p0y, sx, sy) * 3]!
  }

  return null
}

/**
 * Find the nearest walkable local sub-tile around `(targetX, targetY)` within `maxRadius`.
 * Ties are broken by Euclidean distance toward `(fromX, fromY)` when provided.
 */
export function findNearestWalkableLocal(
  grid: SubTileWalkabilityGrid,
  targetX: number,
  targetY: number,
  maxRadius = 10,
  fromX?: number,
  fromY?: number,
  unitSize: 1 | 2 = 1,
): SubTilePoint | null {
  const tx = Math.max(0, Math.min(grid.subWidth - 1, Math.floor(targetX)))
  const ty = Math.max(0, Math.min(grid.subHeight - 1, Math.floor(targetY)))
  if (isUnitWalkableLocal(grid, tx, ty, unitSize)) {
    return { x: tx, y: ty }
  }

  const refX = fromX ?? tx
  const refY = fromY ?? ty

  for (let r = 1; r <= maxRadius; r++) {
    let best: SubTilePoint | null = null
    let bestTargetDistSq = Infinity
    let bestRefDistSq = Infinity

    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue
        const nx = tx + dx
        const ny = ty + dy
        if (!isUnitWalkableLocal(grid, nx, ny, unitSize)) continue
        const targetDistSq = dx * dx + dy * dy
        const rdx = nx - refX
        const rdy = ny - refY
        const refDistSq = rdx * rdx + rdy * rdy
        if (
          targetDistSq < bestTargetDistSq ||
          (targetDistSq === bestTargetDistSq && refDistSq < bestRefDistSq)
        ) {
          bestTargetDistSq = targetDistSq
          bestRefDistSq = refDistSq
          best = { x: nx, y: ny }
        }
      }
    }

    if (best) return best
  }
  return null
}

/**
 * Smooth a dense A* sub-tile path using supercover Bresenham LOS string-pulling.
 */
export function smoothPathLocal(
  grid: SubTileWalkabilityGrid,
  rawPath: readonly SubTilePoint[],
  unitSize: 1 | 2 = 1,
): SubTilePoint[] {
  if (rawPath.length <= 2) return [...rawPath]
  const smoothed: SubTilePoint[] = [rawPath[0]!]
  let anchorIdx = 0

  while (anchorIdx < rawPath.length - 1) {
    const anchor = rawPath[anchorIdx]!
    let furthestIdx = anchorIdx + 1
    for (let probeIdx = rawPath.length - 1; probeIdx > anchorIdx + 1; probeIdx--) {
      const candidate = rawPath[probeIdx]!
      if (hasLineOfSightLocal(grid, anchor.x, anchor.y, candidate.x, candidate.y, unitSize)) {
        furthestIdx = probeIdx
        break
      }
    }
    smoothed.push(rawPath[furthestIdx]!)
    anchorIdx = furthestIdx
  }

  return smoothed
}

/**
 * Binary min-heap keyed on `fScore` for fast A* open-set extraction.
 */
class MinHeap {
  private readonly nodes: number[] = []
  private readonly priorities: number[] = []

  get size(): number {
    return this.nodes.length
  }

  clear(): void {
    this.nodes.length = 0
    this.priorities.length = 0
  }

  push(node: number, priority: number): void {
    let idx = this.nodes.length
    this.nodes.push(node)
    this.priorities.push(priority)
    while (idx > 0) {
      const parentIdx = (idx - 1) >> 1
      if (this.priorities[parentIdx]! <= priority) break
      this.nodes[idx] = this.nodes[parentIdx]!
      this.priorities[idx] = this.priorities[parentIdx]!
      idx = parentIdx
    }
    this.nodes[idx] = node
    this.priorities[idx] = priority
  }

  pop(): number | undefined {
    const len = this.nodes.length
    if (len === 0) return undefined
    const top = this.nodes[0]!
    const lastNode = this.nodes.pop()!
    const lastPrio = this.priorities.pop()!
    if (len > 1) {
      const half = (len - 1) >> 1
      let idx = 0
      while (idx < half) {
        let bestChild = (idx << 1) + 1
        const rightChild = bestChild + 1
        if (
          rightChild < len - 1 &&
          this.priorities[rightChild]! < this.priorities[bestChild]!
        ) {
          bestChild = rightChild
        }
        if (lastPrio <= this.priorities[bestChild]!) break
        this.nodes[idx] = this.nodes[bestChild]!
        this.priorities[idx] = this.priorities[bestChild]!
        idx = bestChild
      }
      this.nodes[idx] = lastNode
      this.priorities[idx] = lastPrio
    }
    return top
  }
}

// Reusable module-level A* scratch buffers keyed by generation ID (#1035).
// Eliminates per-call TypedArray allocations + O(w*h) `.fill()` across 50,000+ sub-tile grids.
let astarCapacity = 0
let astarSeenGen = new Uint32Array(0)
let astarClosedGen = new Uint32Array(0)
let astarGScore = new Float32Array(0)
let astarParent = new Int32Array(0)
let astarGenId = 0
const astarOpenHeap = new MinHeap()

function ensureAstarBuffers(totalCells: number): number {
  if (totalCells > astarCapacity) {
    astarCapacity = Math.max(totalCells, 65536)
    astarSeenGen = new Uint32Array(astarCapacity)
    astarClosedGen = new Uint32Array(astarCapacity)
    astarGScore = new Float32Array(astarCapacity)
    astarParent = new Int32Array(astarCapacity)
    astarGenId = 0
  }
  astarGenId = (astarGenId + 1) >>> 0
  if (astarGenId === 0) {
    astarSeenGen.fill(0)
    astarClosedGen.fill(0)
    astarGenId = 1
  }
  astarOpenHeap.clear()
  return astarGenId
}

/**
 * Run PATHTYPE_STRAIGHT pathfinding in level-local sub-tile coordinates (D2Common/src/Path/PathMisc.cpp:583-620).
 *
 * 1.13c Ground Truth:
 *   - Target delta > 100 sub-tiles is rejected.
 *   - If target collides (`COLLISION_CheckAnyCollisionWithPattern`), prepares target via
 *     `PATH_PreparePathTargetForPathUpdate` (`0x6FD85E00`) + `PATH_FindValidTargetCoordsByMovingOrthogonally`
 *     (`0x6FD85D40`) by stepping from target toward start.
 *   - First traces a straight line toward the goal.
 *   - If unobstructed, returns the straight line.
 *   - If blocked and Euclidean distance squared <= 18^2 (324), invokes local A* around the obstacle.
 *   - If distance squared > 324 or A* fails, stops at the obstacle.
 *   - All paths are capped at MAXPATHLEN (78).
 */
export function findPathLocal(
  grid: SubTileWalkabilityGrid,
  startX: number,
  startY: number,
  goalX: number,
  goalY: number,
  options: PathfindOptions = {},
): PathfindResult {
  const deltaX = Math.abs(goalX - startX)
  const deltaY = Math.abs(goalY - startY)
  if (deltaX > MAX_STRAIGHT_DISTANCE_DELTA || deltaY > MAX_STRAIGHT_DISTANCE_DELTA) {
    return { path: [], rawPath: [], reachedGoal: false, expandedNodes: 0 }
  }

  const maxExpanded = options.maxExpandedNodes ?? 16384
  const smooth = options.smooth ?? true
  const nearestRadius = options.nearestTargetRadius ?? 10
  const allowPartial = options.allowPartial ?? true
  const unitSize: 1 | 2 = options.unitSize === 2 ? 2 : 1
  const maxAstarDistSq = options.maxAstarObstacleDistanceSq ?? MAX_ASTAR_OBSTACLE_DISTANCE_SQ

  const w = grid.subWidth
  const h = grid.subHeight
  if (w <= 0 || h <= 0) {
    return { path: [], rawPath: [], reachedGoal: false, expandedNodes: 0 }
  }

  // 1.13c `PATH_AStar_ComputePath` (0x6FDCB630) starts from `tStartCoord` directly if the center
  // cell is walkable, even when the unit is currently standing immediately adjacent to a wall/door.
  const floorStartX = Math.floor(startX)
  const floorStartY = Math.floor(startY)
  const resolvedStart = isCellWalkableLocal(grid, floorStartX, floorStartY)
    ? { x: floorStartX, y: floorStartY }
    : (findNearestWalkableLocal(grid, startX, startY, nearestRadius, undefined, undefined, unitSize) ??
      findNearestWalkableLocal(grid, startX, startY, nearestRadius, undefined, undefined, 1))
  if (!resolvedStart) {
    return { path: [], rawPath: [], reachedGoal: false, expandedNodes: 0 }
  }

  const floorGoalX = Math.floor(goalX)
  const floorGoalY = Math.floor(goalY)
  const rawGoalDistSq =
    (floorGoalX - resolvedStart.x) * (floorGoalX - resolvedStart.x) +
    (floorGoalY - resolvedStart.y) * (floorGoalY - resolvedStart.y)
  const preparedGoal = isUnitWalkableLocal(grid, floorGoalX, floorGoalY, unitSize)
    ? { x: floorGoalX, y: floorGoalY }
    : preparePathTargetLocal(
        grid,
        resolvedStart.x,
        resolvedStart.y,
        floorGoalX,
        floorGoalY,
        unitSize,
      )
  const preparedShiftSq = preparedGoal
    ? (preparedGoal.x - floorGoalX) * (preparedGoal.x - floorGoalX) +
      (preparedGoal.y - floorGoalY) * (preparedGoal.y - floorGoalY)
    : Infinity
  const preparedCollapsedToStart =
    preparedGoal !== null &&
    preparedGoal.x === resolvedStart.x &&
    preparedGoal.y === resolvedStart.y &&
    rawGoalDistSq > 2
  let effectiveUnitSize: 1 | 2 | 3 = unitSize
  // A valid D2Common #10142 prepared target (PATH_PreparePathTargetForPathUpdate) is the 1.13c
  // server endPos; only re-snap a far-shifted prepared goal when the clicked cell itself is walkable
  // (df0cd4b0 / #868). Clicking inside a solid footprint (e.g. Rogue Encampment tents) must keep
  // the prepared goal or the client diverges from the server and gets 0x15-resynced (#1975).
  let resolvedGoal =
    (!preparedGoal ||
      preparedCollapsedToStart ||
      (preparedShiftSq > 16 && isCellWalkableLocal(grid, floorGoalX, floorGoalY))) &&
    unitSize === 2 &&
    rawGoalDistSq <= maxAstarDistSq
      ? (findNearestWalkableLocal(
          grid,
          floorGoalX,
          floorGoalY,
          Math.min(nearestRadius, 5),
          resolvedStart.x,
          resolvedStart.y,
          unitSize,
        ) ?? preparedGoal)
      : preparedGoal
  if (
    (!resolvedGoal ||
      (resolvedGoal.x === resolvedStart.x &&
        resolvedGoal.y === resolvedStart.y &&
        rawGoalDistSq > 2)) &&
    rawGoalDistSq <= maxAstarDistSq
  ) {
    const unit1Goal = isCellWalkableLocal(grid, floorGoalX, floorGoalY)
      ? { x: floorGoalX, y: floorGoalY }
      : findNearestWalkableLocal(
          grid,
          floorGoalX,
          floorGoalY,
          Math.min(nearestRadius, 5),
          resolvedStart.x,
          resolvedStart.y,
          1,
        )
    if (
      unit1Goal &&
      (unit1Goal.x !== resolvedStart.x || unit1Goal.y !== resolvedStart.y)
    ) {
      resolvedGoal = unit1Goal
      effectiveUnitSize = 1
    }
  }
  if (!resolvedGoal) {
    return {
      path: [resolvedStart],
      rawPath: [resolvedStart],
      reachedGoal: false,
      expandedNodes: 0,
    }
  }

  const sx = resolvedStart.x
  const sy = resolvedStart.y
  const gx = resolvedGoal.x
  const gy = resolvedGoal.y

  if (sx === gx && sy === gy) {
    const pt = { x: sx, y: sy }
    return { path: [pt], rawPath: [pt], reachedGoal: true, expandedNodes: 1 }
  }

  // PATHTYPE_STRAIGHT: trace straight ray
  const ray = traceStraightRayLocal(grid, sx, sy, gx, gy, effectiveUnitSize)
  if (!ray.blocked) {
    const rawPath = ray.points.slice(0, MAXPATHLEN)
    const finalPath = smooth ? [{ x: sx, y: sy }, { x: gx, y: gy }] : rawPath
    return {
      path: finalPath,
      rawPath,
      reachedGoal: true,
      expandedNodes: 1,
    }
  }

  // Obstructed ray: check distance squared
  const distSq = (gx - sx) * (gx - sx) + (gy - sy) * (gy - sy)
  if (distSq > maxAstarDistSq) {
    // Distance > 18 sub-tiles: 1.13c PATH_Straight_Compute (0x6FDB7AD0) does not invoke A*,
    // continuing via PATH_Toward_6FDAA9F0 (0x6FDB78B0) 3-direction wall-sliding.
    const toward = traceTowardLocal(grid, ray.points, gx, gy, effectiveUnitSize)
    const rawPath = toward.points.slice(0, MAXPATHLEN)
    const finalPath =
      smooth && rawPath.length > 2 ? smoothPathLocal(grid, rawPath, effectiveUnitSize) : rawPath
    return {
      path: finalPath.slice(0, MAXPATHLEN),
      rawPath,
      reachedGoal: toward.reachedGoal,
      expandedNodes: 1,
    }
  }

  // Distance squared <= 324 (18^2): invoke local A* to navigate around obstacle
  const totalCells = w * h
  const gen = ensureAstarBuffers(totalCells)
  const seenGen = astarSeenGen
  const closedGen = astarClosedGen
  const gScore = astarGScore
  const parent = astarParent
  const open = astarOpenHeap

  const startIdx = sy * w + sx
  const goalIdx = gy * w + gx
  seenGen[startIdx] = gen
  gScore[startIdx] = 0
  parent[startIdx] = -1

  const initialH = octileHeuristic(sx, sy, gx, gy)
  open.push(startIdx, initialH)

  let expandedNodes = 0
  let bestIdx = startIdx
  let bestH = initialH
  let reachedGoal = false

  while (open.size > 0 && expandedNodes < maxExpanded) {
    const currentIdx = open.pop()!
    if (closedGen[currentIdx] === gen) continue
    closedGen[currentIdx] = gen
    expandedNodes++

    if (currentIdx === goalIdx) {
      reachedGoal = true
      bestIdx = goalIdx
      break
    }

    const cx = currentIdx % w
    const cy = (currentIdx - cx) / w
    const cg = gScore[currentIdx]!

    const ch = octileHeuristic(cx, cy, gx, gy)
    if (ch < bestH) {
      bestH = ch
      bestIdx = currentIdx
    }

    for (const dir of DIRS_8) {
      const nx = cx + dir.dx
      const ny = cy + dir.dy
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
      const nIdx = ny * w + nx
      if (closedGen[nIdx] === gen) continue
      if (!isUnitWalkableLocal(grid, nx, ny, effectiveUnitSize)) continue

      // Prevent diagonal corner cutting
      if (dir.dx !== 0 && dir.dy !== 0) {
        if (!canStepDiagonalLocal(grid, cx, cy, dir.dx, dir.dy, effectiveUnitSize)) {
          continue
        }
      }

      const tentativeG = cg + dir.cost
      if (seenGen[nIdx] !== gen || tentativeG < gScore[nIdx]!) {
        seenGen[nIdx] = gen
        gScore[nIdx] = tentativeG
        parent[nIdx] = currentIdx
        const f = tentativeG + octileHeuristic(nx, ny, gx, gy)
        open.push(nIdx, f)
      }
    }
  }

  const endIdx = reachedGoal ? goalIdx : allowPartial ? bestIdx : -1
  if (endIdx < 0 || (!reachedGoal && endIdx === startIdx)) {
    // If A* failed or could not leave start, fall back to 1.13c PATH_Toward_6FDAA9F0 (0x6FDB78B0)
    const toward = traceTowardLocal(grid, ray.points, gx, gy, effectiveUnitSize)
    const rawPath = toward.points.slice(0, MAXPATHLEN)
    const finalPath =
      smooth && rawPath.length > 2 ? smoothPathLocal(grid, rawPath, effectiveUnitSize) : rawPath
    return {
      path: finalPath.slice(0, MAXPATHLEN),
      rawPath,
      reachedGoal: toward.reachedGoal,
      expandedNodes,
    }
  }

  const rawPath: SubTilePoint[] = []
  let trace = endIdx
  while (trace !== -1) {
    const tx = trace % w
    const ty = (trace - tx) / w
    rawPath.push({ x: tx, y: ty })
    if (trace === startIdx) break
    trace = parent[trace]!
  }
  rawPath.reverse()

  const cappedRaw = rawPath.slice(0, MAXPATHLEN)
  const finalPath = smooth ? smoothPathLocal(grid, cappedRaw, effectiveUnitSize) : cappedRaw
  return {
    path: finalPath.slice(0, MAXPATHLEN),
    rawPath: cappedRaw,
    reachedGoal,
    expandedNodes,
  }
}

/**
 * Run 8-directional A* pathfinding in D2 world sub-tile coordinates.
 * Translates world sub-tiles by `(grid.subOriginX, grid.subOriginY)` and returns
 * waypoints in world sub-tile coordinates.
 */
export function findPathWorld(
  grid: SubTileWalkabilityGrid,
  worldStartX: number,
  worldStartY: number,
  worldGoalX: number,
  worldGoalY: number,
  options: PathfindOptions = {},
): PathfindResult {
  const ox = grid.subOriginX ?? 0
  const oy = grid.subOriginY ?? 0
  const localRes = findPathLocal(
    grid,
    worldStartX - ox,
    worldStartY - oy,
    worldGoalX - ox,
    worldGoalY - oy,
    options,
  )
  if (ox === 0 && oy === 0) return localRes
  return {
    path: localRes.path.map(p => ({ x: p.x + ox, y: p.y + oy })),
    rawPath: localRes.rawPath.map(p => ({ x: p.x + ox, y: p.y + oy })),
    reachedGoal: localRes.reachedGoal,
    expandedNodes: localRes.expandedNodes,
  }
}

export interface D2CommonPathRoomRect {
  readonly worldSubX: number
  readonly worldSubY: number
  readonly subW: number
  readonly subH: number
  readonly areaId?: number | undefined
}

export interface D2CommonPathView extends SubTileWalkabilityGrid {
  readonly areaId?: number | undefined
  readonly levelId?: number | undefined
  readonly collision?: Uint16Array | undefined
  readonly collisionMask?: Uint16Array | undefined
  readonly collisionMasks?: Uint16Array | undefined
  readonly rooms?: readonly D2CommonPathRoomRect[] | undefined
}

export interface D2CommonPlayerPathResult {
  /** Waypoints from start (index 0) to end (last index), or `[]` when 0 steps computed. */
  readonly path: readonly SubTilePoint[]
  /** True when the computed path reached within 1 sub-tile of the prepared target. */
  readonly reachedGoal: boolean
  /** Prepared target coordinate (`pDynamicPath.tFinalTargetCoord`). */
  readonly finalTarget: SubTilePoint
}

function isTownAreaId113c(areaId: number): boolean {
  return areaId === 1 || areaId === 40 || areaId === 75 || areaId === 103 || areaId === 109
}

function readWorldCollisionWordFromViews(
  allViews: readonly D2CommonPathView[],
  wx: number,
  wy: number,
): number {
  let best = COLLIDE_MASK_INVALID
  let matched = false
  for (let i = 0; i < allViews.length; i++) {
    const v = allViews[i]!
    const lx = wx - (v.subOriginX ?? 0)
    const ly = wy - (v.subOriginY ?? 0)
    if (lx < 0 || ly < 0 || lx >= v.subWidth || ly >= v.subHeight) continue
    const idx = ly * v.subWidth + lx
    const coll = v.collision ?? v.collisionMask ?? v.collisionMasks
    const word = coll
      ? (coll[idx] ?? COLLIDE_MASK_INVALID) & 0xffff
      : v.walkable[idx] === 1
        ? 0
        : COLLIDE_MASK_WALK
    if (!matched || (word & (COLLIDE_BLANK | COLLIDE_WALL)) === 0) {
      best = word
      matched = true
      if ((word & COLLIDE_MASK_WALK) === 0) return word
    }
  }
  return best
}

const EMPTY_WALKABLE: ArrayLike<number> = new Uint8Array(0)

class SingleViewPathCollisionGrid implements PathCollisionGrid {
  private ox = 0
  private oy = 0
  private w = 0
  private h = 0
  private coll: Uint16Array | undefined = undefined
  private walkable: ArrayLike<number> = EMPTY_WALKABLE
  private ovCount = 0
  private ovKey0 = 0
  private ovVal0 = 0
  private ovKey1 = 0
  private ovVal1 = 0
  private overlay: Map<number, number> | null = null

  constructor(view?: D2CommonPathView) {
    if (view !== undefined) this.reset(view)
  }

  reset(view: D2CommonPathView): void {
    this.ox = view.subOriginX ?? 0
    this.oy = view.subOriginY ?? 0
    this.w = view.subWidth
    this.h = view.subHeight
    this.coll = view.collision ?? view.collisionMask ?? view.collisionMasks
    this.walkable = view.walkable
    this.ovCount = 0
    if (this.overlay !== null && this.overlay.size !== 0) this.overlay.clear()
  }

  release(): void {
    this.w = 0
    this.h = 0
    this.coll = undefined
    this.walkable = EMPTY_WALKABLE
    this.ovCount = 0
    if (this.overlay !== null && this.overlay.size !== 0) this.overlay.clear()
  }

  readBase(x: number, y: number): number {
    const lx = x - this.ox
    const ly = y - this.oy
    if (lx < 0 || ly < 0 || lx >= this.w || ly >= this.h) return COLLIDE_MASK_INVALID
    const idx = ly * this.w + lx
    const coll = this.coll
    if (coll !== undefined) return (coll[idx] ?? COLLIDE_MASK_INVALID) & 0xffff
    return this.walkable[idx] === 1 ? 0 : COLLIDE_MASK_WALK
  }

  get(x: number, y: number): number {
    const ovCount = this.ovCount
    if (ovCount !== 0) {
      const key = ((x & 0xffff) << 16) | (y & 0xffff)
      if (this.ovKey0 === key) return this.ovVal0
      if (ovCount === 2 && this.ovKey1 === key) return this.ovVal1
    }
    const ovMap = this.overlay
    if (ovMap !== null && ovMap.size !== 0) {
      const ov = ovMap.get(((x & 0xffff) << 16) | (y & 0xffff))
      if (ov !== undefined) return ov
    }
    const lx = x - this.ox
    const ly = y - this.oy
    if (lx < 0 || ly < 0 || lx >= this.w || ly >= this.h) return COLLIDE_MASK_INVALID
    const idx = ly * this.w + lx
    const coll = this.coll
    if (coll !== undefined) return (coll[idx] ?? COLLIDE_MASK_INVALID) & 0xffff
    return this.walkable[idx] === 1 ? 0 : COLLIDE_MASK_WALK
  }

  set(x: number, y: number, value: number): void {
    const masked = value & 0xffff
    const key = ((x & 0xffff) << 16) | (y & 0xffff)
    if (masked === this.readBase(x, y)) {
      const ovCount = this.ovCount
      if (ovCount >= 1 && this.ovKey0 === key) {
        if (ovCount === 2) {
          this.ovKey0 = this.ovKey1
          this.ovVal0 = this.ovVal1
        }
        this.ovCount = ovCount - 1
        return
      }
      if (ovCount === 2 && this.ovKey1 === key) {
        this.ovCount = 1
        return
      }
      if (this.overlay !== null && this.overlay.size !== 0) {
        this.overlay.delete(key)
      }
      return
    }
    const ovCount = this.ovCount
    if (ovCount >= 1 && this.ovKey0 === key) {
      this.ovVal0 = masked
      return
    }
    if (ovCount === 2 && this.ovKey1 === key) {
      this.ovVal1 = masked
      return
    }
    const existingMap = this.overlay
    if (existingMap === null || !existingMap.has(key)) {
      if (ovCount === 0) {
        this.ovKey0 = key
        this.ovVal0 = masked
        this.ovCount = 1
        return
      }
      if (ovCount === 1) {
        this.ovKey1 = key
        this.ovVal1 = masked
        this.ovCount = 2
        return
      }
    }
    let ovMap = existingMap
    if (ovMap === null) {
      ovMap = new Map<number, number>()
      this.overlay = ovMap
    }
    ovMap.set(key, masked)
  }
}

class MultiViewPathCollisionGrid implements PathCollisionGrid {
  private readonly allViews: readonly D2CommonPathView[]
  private overlay: Map<number, number> | null = null

  constructor(allViews: readonly D2CommonPathView[]) {
    this.allViews = allViews
  }

  get(x: number, y: number): number {
    const ovMap = this.overlay
    if (ovMap !== null && ovMap.size !== 0) {
      const ov = ovMap.get(((x & 0xffff) << 16) | (y & 0xffff))
      if (ov !== undefined) return ov
    }
    return readWorldCollisionWordFromViews(this.allViews, x, y)
  }

  set(x: number, y: number, value: number): void {
    const masked = value & 0xffff
    const key = ((x & 0xffff) << 16) | (y & 0xffff)
    if (masked === readWorldCollisionWordFromViews(this.allViews, x, y)) {
      if (this.overlay !== null && this.overlay.size !== 0) {
        this.overlay.delete(key)
      }
      return
    }
    let ovMap = this.overlay
    if (ovMap === null) {
      ovMap = new Map<number, number>()
      this.overlay = ovMap
    }
    ovMap.set(key, masked)
  }
}

type MutablePathRoom = PathRoom & { adjacentRooms: readonly PathRoom[] }

const SCRATCH_SINGLE_VIEW_GRID = new SingleViewPathCollisionGrid()
const SCRATCH_PLAYER_UNIT: PathUnit = {
  dwUnitType: UNIT_PLAYER,
  dwClassId: 0,
  dwUnitId: 1,
  dwAnimMode: 2,
  dwFlags: 1,
  dwFlagEx: 0,
  pDynamicPath: null,
  pStaticPath: null,
  objectTxt: null,
}
let scratchPlayerPath: DynamicPath | null = null
let scratchPlayerPathInUse = false

function resetScratchPlayerDynamicPath(
  p: DynamicPath,
  pRoom: PathRoom,
  nX: number,
  nY: number,
  pUnit: PathUnit,
): void {
  const prevPts = p.dwPathPoints
  if (prevPts > 0) {
    const limit = prevPts < p.PathPoints.length ? prevPts : p.PathPoints.length
    for (let i = 0; i < limit; i++) {
      const pt = p.PathPoints[i]!
      pt.X = 0
      pt.Y = 0
    }
  }
  const prevSaved = p.nSavedStepsCount
  if (prevSaved > 1) {
    const limit = prevSaved < p.SavedSteps.length ? prevSaved : p.SavedSteps.length
    for (let i = 1; i < limit; i++) {
      const st = p.SavedSteps[i]!
      st.X = 0
      st.Y = 0
    }
  }
  p.dwClientCoordX = 0
  p.dwClientCoordY = 0
  p.tTargetCoord.X = 0
  p.tTargetCoord.Y = 0
  p.tPrevTargetCoord.X = 0
  p.tPrevTargetCoord.Y = 0
  p.tFinalTargetCoord.X = 0
  p.tFinalTargetCoord.Y = 0
  p.pPreviousRoom = null
  p.dwCurrentPointIdx = 0
  p.dwPathPoints = 0
  p.dwFlags = 0
  p.unk0x38 = 0
  p.dwPathType = 0
  p.dwPrevPathType = 0
  p.nCollidedWithMask = 0
  p.pTargetUnit = null
  p.dwTargetType = 0
  p.dwTargetId = 0
  p.nDirection = 0
  p.nNewDirection = 0
  p.nDiffDirection = 0
  p.unk0x67 = 0
  p.dwSpeed = 0
  p.tDirectionVector.nX = 0
  p.tDirectionVector.nY = 0
  p.tVelocityVector.nX = 0
  p.tVelocityVector.nY = 0
  p.nPreviousVelocity = 0
  p.dwMaxVelocity = 0
  p.dwAcceleration = 0
  p.dwAccelerationsCounter = 0
  p.nDist = 0
  p.nDistance = 0
  p.nDirOffset = 0

  pUnit.dwAnimMode = 2
  pUnit.dwFlags = 1
  pUnit.dwFlagEx = 0
  pUnit.pStaticPath = null
  pUnit.pDynamicPath = p
  p.pUnit = pUnit
  const unitSize = UNITS_GetUnitSizeX(pUnit) >>> 0
  p.dwUnitSize = unitSize
  p.dwCollisionPattern = D2Common_11281_CollisionPatternFromSize(pUnit, unitSize | 0) >>> 0
  p.dwPrecisionX = toFP16Center(nX)
  p.dwPrecisionY = toFP16Center(nY)
  p.SavedSteps[0]!.X = nX & 0xffff
  p.SavedSteps[0]!.Y = nY & 0xffff
  p.dwVelocity = 0x800
  p.pRoom = pRoom
  p.nStepNum = 0
  p.nSavedStepsCount = 1
  p.nFootprintCollisionMask = COLLIDE_PLAYER
  p.nMoveTestCollisionMask = COLLIDE_MASK_PLAYER_PATH
  PATH_SetType(p, PATHTYPE_STRAIGHT)
  p.nDistMax = 73
  p.nIDAStarInitFScore = 70
  PATH_AddCollisionFootprintForUnit(pUnit)
  UNITROOM_AddUnitToRoom(pUnit, pRoom)
  PATH_UpdateClientCoords(p)
  p.dwFlags = (p.dwFlags | PATH_UNKNOWN_FLAG_0x00010) >>> 0
}

function pushUniquePathRoom(
  rooms: MutablePathRoom[],
  seenRoomKeys: Set<string>,
  sharedGrid: PathCollisionGrid,
  subX: number,
  subY: number,
  subW: number,
  subH: number,
  isTown: boolean,
): void {
  if (subW <= 0 || subH <= 0) return
  const key = `${subX},${subY},${subW},${subH}`
  if (seenRoomKeys.has(key)) return
  seenRoomKeys.add(key)
  rooms.push({
    subX,
    subY,
    subW,
    subH,
    isTown,
    adjacentRooms: [],
    grid: sharedGrid,
  })
}

function appendViewPathRooms(
  v: D2CommonPathView,
  sx: number,
  sy: number,
  rooms: MutablePathRoom[],
  seenRoomKeys: Set<string>,
  sharedGrid: PathCollisionGrid,
): void {
  const vox = v.subOriginX ?? 0
  const voy = v.subOriginY ?? 0
  const vw = v.subWidth
  const vh = v.subHeight
  const viewAreaId = v.areaId ?? v.levelId ?? 0
  const viewIsTown = isTownAreaId113c(viewAreaId)
  const vRooms = v.rooms
  let hasCoveringRooms = false
  if (vRooms !== undefined && vRooms.length > 0) {
    const startInView = sx >= vox && sy >= voy && sx < vox + vw && sy < voy + vh
    if (!startInView) {
      hasCoveringRooms = true
    } else {
      for (let j = 0; j < vRooms.length; j++) {
        const r = vRooms[j]!
        if (sx >= r.worldSubX && sy >= r.worldSubY && sx < r.worldSubX + r.subW && sy < r.worldSubY + r.subH) {
          hasCoveringRooms = true
          break
        }
      }
    }
  }
  if (hasCoveringRooms && vRooms) {
    for (let j = 0; j < vRooms.length; j++) {
      const r = vRooms[j]!
      const roomAreaId = r.areaId ?? viewAreaId
      pushUniquePathRoom(rooms, seenRoomKeys, sharedGrid, r.worldSubX, r.worldSubY, r.subW, r.subH, isTownAreaId113c(roomAreaId))
    }
  } else {
    pushUniquePathRoom(rooms, seenRoomKeys, sharedGrid, vox, voy, vw, vh, viewIsTown)
  }
}

/**
 * 1.13c `D2Common_10142` (`0x6FD86230`) + `PATH_Straight_Compute` (`0x6FDB7AD0`, `PATHTYPE_STRAIGHT = 7`)
 * player pathfinder in world sub-tile coordinates (Issue #210):
 * - Builds `PathRoom`s from `primaryView.rooms` (and any connected `extraViews.rooms`) and links
 *   `adjacentRooms` via `buildAdjacentRoomLists` (`tile gap < 6`, `0x6FD60B10`).
 * - Rejects targets outside the `3x3` room neighborhood (`DUNGEON_GetRoomAtPosition` `0x6FD90A60`).
 * - Prepares blocked target coordinates via `PATH_PreparePathTargetForPathUpdate` (`0x6FD85E00`) +
 *   `PATH_FindValidTargetCoordsByMovingOrthogonally` (`0x6FD85D40`).
 * - Runs `PATH_Toward_6FDAA9F0` (`0x6FDB78B0`, stopping when `sub_6FDABA50 <= 1`), with
 *   `PATH_AStar_ComputePath` (`0x6FDCB630`) fallback only when `distSq <= 324` (`18^2`).
 */
export function findPlayerPathD2Common113c(
  primaryView: D2CommonPathView,
  worldStartX: number,
  worldStartY: number,
  worldGoalX: number,
  worldGoalY: number,
  extraViews: readonly D2CommonPathView[] = [],
  targetUnit: PathUnit | null = null,
): D2CommonPlayerPathResult {
  const sx = toSubTileInt(worldStartX)
  const sy = toSubTileInt(worldStartY)
  const tx = toSubTileInt(worldGoalX)
  const ty = toSubTileInt(worldGoalY)

  if (
    sx < 0 ||
    sy < 0 ||
    tx < 0 ||
    ty < 0 ||
    Math.abs(tx - sx) > MAX_STRAIGHT_DISTANCE_DELTA ||
    Math.abs(ty - sy) > MAX_STRAIGHT_DISTANCE_DELTA
  ) {
    return { path: [], reachedGoal: false, finalTarget: { x: tx, y: ty } }
  }

  const isSingleView = extraViews.length === 0
  const useScratch = isSingleView && targetUnit === null && !scratchPlayerPathInUse
  if (useScratch) scratchPlayerPathInUse = true
  try {
  let sharedGrid: PathCollisionGrid
  let allViews: readonly D2CommonPathView[] | null = null
  if (isSingleView) {
    const singleGrid = useScratch ? SCRATCH_SINGLE_VIEW_GRID : new SingleViewPathCollisionGrid()
    singleGrid.reset(primaryView)
    if (sx === tx && sy === ty) {
      if ((singleGrid.readBase(sx, sy) & COLLIDE_MASK_WALK) !== 0) {
        return { path: [], reachedGoal: false, finalTarget: { x: tx, y: ty } }
      }
      const pt = { x: sx, y: sy }
      return { path: [pt], reachedGoal: true, finalTarget: pt }
    }
    sharedGrid = singleGrid
  } else {
    allViews = [primaryView, ...extraViews]
    if (sx === tx && sy === ty) {
      if ((readWorldCollisionWordFromViews(allViews, sx, sy) & COLLIDE_MASK_WALK) !== 0) {
        return { path: [], reachedGoal: false, finalTarget: { x: tx, y: ty } }
      }
      const pt = { x: sx, y: sy }
      return { path: [pt], reachedGoal: true, finalTarget: pt }
    }
    sharedGrid = new MultiViewPathCollisionGrid(allViews)
  }

  const rooms: MutablePathRoom[] = []
  if (isSingleView && (primaryView.rooms === undefined || primaryView.rooms.length === 0)) {
    const vw = primaryView.subWidth
    const vh = primaryView.subHeight
    if (vw > 0 && vh > 0) {
      rooms.push({
        subX: primaryView.subOriginX ?? 0,
        subY: primaryView.subOriginY ?? 0,
        subW: vw,
        subH: vh,
        isTown: isTownAreaId113c(primaryView.areaId ?? primaryView.levelId ?? 0),
        adjacentRooms: [],
        grid: sharedGrid,
      })
    }
  } else {
    const seenRoomKeys = new Set<string>()
    if (allViews === null) {
      appendViewPathRooms(primaryView, sx, sy, rooms, seenRoomKeys, sharedGrid)
    } else {
      for (let i = 0; i < allViews.length; i++) {
        appendViewPathRooms(allViews[i]!, sx, sy, rooms, seenRoomKeys, sharedGrid)
      }
    }
  }

  let startRoom: PathRoom | null = null
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (sx >= r.subX && sy >= r.subY && sx < r.subX + r.subW && sy < r.subY + r.subH) {
      startRoom = r
      break
    }
  }
  if (!startRoom) {
    return { path: [], reachedGoal: false, finalTarget: { x: tx, y: ty } }
  }

  if (rooms.length === 1) {
    const only = rooms[0]!
    only.adjacentRooms = [only]
  } else {
    const adjMap = buildAdjacentRoomLists(rooms)
    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i]!
      r.adjacentRooms = adjMap.get(r) ?? [r]
    }
  }

  let unit: PathUnit
  let path: DynamicPath
  if (useScratch) {
    unit = SCRATCH_PLAYER_UNIT
    if (scratchPlayerPath === null) scratchPlayerPath = new DynamicPath()
    path = scratchPlayerPath
    resetScratchPlayerDynamicPath(path, startRoom, sx, sy, unit)
  } else {
    unit = {
      dwUnitType: UNIT_PLAYER,
      dwClassId: 0,
      dwUnitId: 1,
      dwAnimMode: 2,
      dwFlags: 1,
      dwFlagEx: 0,
      pDynamicPath: null,
      pStaticPath: null,
      objectTxt: null,
    }
    path = PATH_AllocDynamicPath(startRoom, sx, sy, unit, 1)
  }
  if (targetUnit) {
    const tgtX = targetUnit.pDynamicPath
      ? targetUnit.pDynamicPath.wPosX
      : (targetUnit.pStaticPath?.x ?? tx)
    const tgtY = targetUnit.pDynamicPath
      ? targetUnit.pDynamicPath.wPosY
      : (targetUnit.pStaticPath?.y ?? ty)
    let tgtRoom: PathRoom = startRoom
    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i]!
      if (tgtX >= r.subX && tgtY >= r.subY && tgtX < r.subX + r.subW && tgtY < r.subY + r.subH) {
        tgtRoom = r
        break
      }
    }
    let clonedTarget: PathUnit
    if (targetUnit.pStaticPath) {
      clonedTarget = {
        ...targetUnit,
        pStaticPath: { room: tgtRoom, x: tgtX, y: tgtY },
      }
    } else if (targetUnit.pDynamicPath) {
      const srcPath = targetUnit.pDynamicPath
      const clonedPath = Object.assign(new DynamicPath(), srcPath, { pRoom: tgtRoom })
      clonedTarget = {
        ...targetUnit,
        pDynamicPath: clonedPath,
      }
      clonedPath.pUnit = clonedTarget
    } else {
      clonedTarget = targetUnit
    }
    PATH_SetTargetUnit(path, clonedTarget)
  } else {
    D2COMMON_10170_PathSetTargetPos(path, tx, ty)
  }
  const n = D2Common_10142(path, unit, 0)
  const finalTarget: SubTilePoint = {
    x: path.tFinalTargetCoord.X || tx,
    y: path.tFinalTargetCoord.Y || ty,
  }
  if (n <= 0) {
    return { path: [], reachedGoal: false, finalTarget }
  }

  const points: SubTilePoint[] = [{ x: sx, y: sy }]
  for (let i = 0; i < n; i++) {
    const pt = path.PathPoints[i]!
    const prev = points[points.length - 1]!
    if (pt.X !== prev.x || pt.Y !== prev.y) {
      points.push({ x: pt.X, y: pt.Y })
    }
  }
  // When targeting a solid non-door object, D2Common_10142 temporarily removes its footprint to
  // route toward its center, then restores it; stop the returned waypoint list at the last cell
  // before entering the target object's solid footprint (matching PATH_Step contact stopping).
  const isSolidNonDoorObject =
    targetUnit !== null &&
    targetUnit.dwUnitType === UNIT_OBJECT &&
    targetUnit.objectTxt !== null &&
    !targetUnit.objectTxt.isDoor &&
    Boolean(targetUnit.objectTxt.hasCollision[targetUnit.dwAnimMode])
  if (isSolidNonDoorObject && points.length > 1) {
    const clipped: SubTilePoint[] = [points[0]!]
    let hitObject = false
    for (let i = 1; i < points.length && !hitObject; i += 1) {
      const a = points[i - 1]!
      const b = points[i]!
      let lastClear = a
      COLLISION_RayTrace113c(a.x, a.y, b.x, b.y, (cx, cy) => {
        if (cx === sx && cy === sy) return false
        if ((sharedGrid.get(cx, cy) & COLLIDE_OBJECT) !== 0) {
          hitObject = true
          return true
        }
        lastClear = { x: cx, y: cy }
        return false
      })
      const targetPt = hitObject ? lastClear : b
      const prev = clipped[clipped.length - 1]!
      if (targetPt.x !== prev.x || targetPt.y !== prev.y) {
        clipped.push(targetPt)
      }
    }
    points.length = 0
    points.push(...clipped)
  }
  if (points.length <= 1) {
    return { path: [], reachedGoal: false, finalTarget }
  }
  const endPt = points[points.length - 1]!
  const reachedGoal =
    isSolidNonDoorObject ||
    (Math.abs(endPt.x - finalTarget.x) <= 1 && Math.abs(endPt.y - finalTarget.y) <= 1)
  return {
    path: points,
    reachedGoal,
    finalTarget,
  }
  } finally {
    if (useScratch) {
      SCRATCH_PLAYER_UNIT.pDynamicPath = null
      if (scratchPlayerPath !== null) {
        scratchPlayerPath.pRoom = null
        scratchPlayerPath.pPreviousRoom = null
        scratchPlayerPath.pUnit = null
        scratchPlayerPath.pTargetUnit = null
      }
      SCRATCH_SINGLE_VIEW_GRID.release()
      scratchPlayerPathInUse = false
    }
  }
}
